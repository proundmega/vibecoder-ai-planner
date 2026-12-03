const crypto = require('crypto');

const GitWebhookService = require('../../services/GitWebhookService');
const { encrypt } = require('../../utils/crypto');
const { pool: storePool } = require('../../db');

const HEAD = 'a'.repeat(40);
const GITHUB_REPO = 'acme/widgets';
const GITLAB_REPO = 'group/sub/app';
const FORGEJO_REPO = 'team/app';

const REPOS = {
  github: {
    repoUrl: `https://github.com/${GITHUB_REPO}.git`,
    baseUrl: null,
    secret: 'github-secret',
  },
  gitlab: {
    repoUrl: `https://gitlab.example.com/${GITLAB_REPO}.git`,
    baseUrl: 'https://gitlab.example.com',
    secret: 'gitlab-secret',
  },
  forgejo: {
    repoUrl: `https://git.example.test/${FORGEJO_REPO}.git`,
    baseUrl: 'https://git.example.test',
    secret: 'forgejo-secret',
  },
};

function sign(secret, body) {
  return crypto.createHmac('sha256', secret).update(body).digest('hex');
}

async function createProject() {
  const stamp = `${Date.now()}-${Math.random()}`;
  const user = await global.db.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, 'hash', 'Webhook B2b Test', 'project_admin') RETURNING id`,
    [`webhook-b2b-${stamp}@example.test`]
  );
  const member = await global.db.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, 'hash', 'Webhook B2b Member', 'member') RETURNING id`,
    [`webhook-b2b-member-${stamp}@example.test`]
  );
  const project = await global.db.query(
    `INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id`,
    [`Webhook B2b ${stamp}`, user.rows[0].id]
  );
  await global.db.query(
    `INSERT INTO project_memberships (project_id, user_id, role)
     VALUES ($1, $2, 'member')`,
    [project.rows[0].id, member.rows[0].id]
  );
  return {
    userId: user.rows[0].id,
    memberId: member.rows[0].id,
    projectId: project.rows[0].id,
  };
}

async function setFixLoopMode(ctx, mode) {
  await global.db.query(
    'UPDATE projects SET fix_loop_mode = $1 WHERE id = $2',
    [mode, ctx.projectId]
  );
}

async function addRepo(ctx, provider) {
  const repo = REPOS[provider];
  const result = await global.db.query(
    `INSERT INTO project_repos
       (project_id, provider, repo_url, provider_base_url, auth_mode,
        webhook_secret_encrypted, is_active)
     VALUES ($1, $2, $3, $4, 'pat', $5, TRUE) RETURNING id`,
    [ctx.projectId, provider, repo.repoUrl, repo.baseUrl, encrypt(repo.secret)]
  );
  return result.rows[0].id;
}

async function addTicket(ctx, {
  prUrl = null,
  branch = 'feat/login',
  prState = 'draft',
  status = 'review',
  phase = 'review',
  reviewedSha = HEAD,
  reviewRound = 0,
  fixBranch = null,
} = {}) {
  const result = await global.db.query(
    `INSERT INTO tickets
       (project_id, title, description, status, phase, branch_name, pr_url,
        pr_state, reviewed_sha, review_round, fix_branch, owner_id)
     VALUES ($1, 'Webhook ticket', 'test', $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING id`,
    [
      ctx.projectId, status, phase, branch, prUrl, prState,
      reviewedSha, reviewRound, fixBranch, ctx.userId,
    ]
  );
  return result.rows[0].id;
}

async function addAttempt(ctx, ticketId, {
  reviewedSha,
  round = 0,
  completedAt = '2026-12-01T09:00:00Z',
  verdict = 'request_changes',
} = {}) {
  const result = await global.db.query(
    `INSERT INTO ticket_review_attempts
       (ticket_id, reviewed_sha, status, round, verdict, completed_at)
     VALUES ($1, $2, 'completed', $3, $4, $5)
     RETURNING id`,
    [ticketId, reviewedSha, round, verdict, completedAt]
  );
  return result.rows[0].id;
}

async function cleanup(ctx) {
  await global.db.query('DELETE FROM git_webhook_deliveries WHERE project_id = $1', [ctx.projectId]);
  await global.db.query('DELETE FROM notifications WHERE project_id = $1', [ctx.projectId]);
  await global.db.query('DELETE FROM project_repos WHERE project_id = $1', [ctx.projectId]);
  await global.db.query('DELETE FROM tickets WHERE project_id = $1', [ctx.projectId]);
  await global.db.query('DELETE FROM projects WHERE id = $1', [ctx.projectId]);
  await global.db.query('DELETE FROM users WHERE id = $1', [ctx.userId]);
  await global.db.query('DELETE FROM users WHERE id = $1', [ctx.memberId]);
}

function githubPayload({
  action = 'opened',
  merged = false,
  number = 42,
  repository = GITHUB_REPO,
  url = `https://github.com/${GITHUB_REPO}/pull/${number}`,
  branch = 'feat/github',
  updated = '2026-12-01T10:00:00Z',
} = {}) {
  return {
    action,
    repository: { full_name: repository },
    pull_request: {
      number,
      html_url: url,
      draft: false,
      merged,
      updated_at: updated,
      head: { ref: branch, sha: HEAD },
      base: { ref: 'main' },
    },
  };
}

function githubHeaders(body, deliveryId = `gh-${Date.now()}-${Math.random()}`, event = 'pull_request') {
  return {
    'x-github-event': event,
    'x-github-delivery': deliveryId,
    'x-hub-signature-256': `sha256=${sign(REPOS.github.secret, body)}`,
  };
}

function gitlabPayload({
  action = 'open',
  iid = 7,
  repository = GITLAB_REPO,
  url = `https://gitlab.example.com/${GITLAB_REPO}/-/merge_requests/${iid}`,
  branch = 'feat/gitlab',
  updated = '2026-12-01T10:00:00Z',
  draft = false,
} = {}) {
  return {
    object_kind: 'merge_request',
    project: { path_with_namespace: repository },
    object_attributes: {
      action,
      iid,
      url,
      draft,
      work_in_progress: false,
      updated_at: updated,
      source_branch: branch,
      target_branch: 'main',
      last_commit: { id: HEAD },
    },
  };
}

function gitlabHeaders(body, deliveryId = `gl-${Date.now()}-${Math.random()}`, event = 'Merge Request Hook') {
  return {
    'x-gitlab-event': event,
    'x-gitlab-event-uuid': deliveryId,
    'x-gitlab-token': REPOS.gitlab.secret,
  };
}

function forgejoPayload({
  action = 'opened',
  number = 5,
  repository = FORGEJO_REPO,
  url = `https://git.example.test/${FORGEJO_REPO}/pulls/${number}`,
  branch = 'feat/forgejo',
  updated = '2026-12-01T10:00:00Z',
  merged = false,
  draft = false,
} = {}) {
  return {
    action,
    number,
    repository: {
      full_name: repository,
      owner: { login: repository.split('/')[0] },
      name: repository.split('/')[1],
    },
    pull_request: {
      number,
      html_url: url,
      state: 'open',
      draft,
      merged,
      updated_at: updated,
      head: { ref: branch, sha: HEAD },
      base: { ref: 'main' },
    },
  };
}

function forgejoHeaders(body, deliveryId = `fj-${Date.now()}-${Math.random()}`) {
  return {
    'x-forgejo-event': 'pull_request',
    'x-forgejo-delivery': deliveryId,
    'x-forgejo-signature': sign(REPOS.forgejo.secret, body),
  };
}

async function receive(ctx, provider, payload, headers, deliveryId) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return GitWebhookService.receiveAndBind(
    String(ctx.projectId),
    provider,
    headers || githubHeaders(body, deliveryId),
    Buffer.from(body)
  );
}

async function readTicket(ticketId) {
  const result = await global.db.query(
    `SELECT pr_state, status, phase, review_state, reviewed_sha,
            review_round, fix_branch
       FROM tickets WHERE id = $1`,
    [ticketId]
  );
  return result.rows[0];
}

async function readDeliveries(ctx, deliveryId) {
  const result = await global.db.query(
    `SELECT outcome, error_code, ticket_id
       FROM git_webhook_deliveries
      WHERE project_id = $1 AND delivery_id = $2`,
    [ctx.projectId, deliveryId]
  );
  return result.rows[0];
}

async function readFixRequests(ticketId) {
  const result = await global.db.query(
    `SELECT id, source, branch, reviewed_sha, state, feedback
       FROM ticket_fix_requests
      WHERE ticket_id = $1
      ORDER BY created_at`,
    [ticketId]
  );
  return result.rows;
}

async function readNotifications(ctx, ticketId) {
  const result = await global.db.query(
    `SELECT user_id, type, payload
       FROM notifications
      WHERE project_id = $1 AND ticket_id = $2 AND type = 'git_review'
      ORDER BY user_id`,
    [ctx.projectId, ticketId]
  );
  return result.rows;
}

function reviewPayload({
  state = 'changes_requested',
  commitId = 'b'.repeat(40),
  branch = 'feat/github',
  number = 42,
  submittedAt = '2026-12-01T10:00:00Z',
  url = `https://github.com/${GITHUB_REPO}/pull/${number}`,
  body = 'Please add input validation to the login form.',
  headSha = commitId || HEAD,
} = {}) {
  return {
    action: 'submitted',
    repository: { full_name: GITHUB_REPO },
    review: {
      state,
      commit_id: commitId,
      body,
      submitted_at: submittedAt,
    },
    pull_request: {
      number,
      html_url: url,
      updated_at: submittedAt,
      head: { ref: branch, sha: headSha },
      base: { ref: 'main' },
    },
  };
}

describe('fg-63 B2b receiver composition (real DB)', () => {
  let ctx;

  beforeAll(() => {
    process.env.GIT_WEBHOOKS_ENABLED = 'true';
  });

  afterAll(async () => {
    delete process.env.GIT_WEBHOOKS_ENABLED;
    await storePool.end();
  });

  beforeEach(async () => {
    ctx = await createProject();
  });

  afterEach(async () => {
    await cleanup(ctx);
  });

  test('applies pr_state for GitHub, GitLab and Forgejo through the real providers', async () => {
    await addRepo(ctx, 'github');
    await addRepo(ctx, 'gitlab');
    await addRepo(ctx, 'forgejo');
    const githubTicket = await addTicket(ctx, {
      prUrl: `https://github.com/${GITHUB_REPO}/pull/42`,
      branch: 'feat/github',
    });
    const gitlabTicket = await addTicket(ctx, {
      prUrl: `https://gitlab.example.com/${GITLAB_REPO}/-/merge_requests/7`,
      branch: 'feat/gitlab',
    });
    const forgejoTicket = await addTicket(ctx, {
      prUrl: `https://git.example.test/${FORGEJO_REPO}/pulls/5`,
      branch: 'feat/forgejo',
    });

    const githubBody = JSON.stringify(githubPayload());
    const github = await receive(
      ctx, 'github', githubBody, githubHeaders(githubBody, 'gh-compose')
    );
    expect(github).toMatchObject({ outcome: 'applied', ticketId: String(githubTicket), state: 'open' });
    expect(await readTicket(githubTicket)).toMatchObject({ pr_state: 'open', status: 'review', phase: 'review' });

    const gitlabBody = JSON.stringify(gitlabPayload());
    const gitlab = await receive(
      ctx, 'gitlab', gitlabBody, gitlabHeaders(gitlabBody, 'gl-compose')
    );
    expect(gitlab).toMatchObject({ outcome: 'applied', ticketId: String(gitlabTicket), state: 'open' });
    expect((await readTicket(gitlabTicket)).pr_state).toBe('open');

    const forgejoBody = JSON.stringify(forgejoPayload());
    const forgejo = await receive(
      ctx, 'forgejo', forgejoBody, forgejoHeaders(forgejoBody, 'fj-compose')
    );
    expect(forgejo).toMatchObject({ outcome: 'applied', ticketId: String(forgejoTicket), state: 'open' });
    expect((await readTicket(forgejoTicket)).pr_state).toBe('open');
  });

  test('processes a delivery id at most once', async () => {
    await addRepo(ctx, 'github');
    const ticketId = await addTicket(ctx, {
      prUrl: `https://github.com/${GITHUB_REPO}/pull/42`,
      branch: 'feat/github',
    });
    const body = JSON.stringify(githubPayload());
    const headers = githubHeaders(body, 'gh-duplicate');

    const first = await receive(ctx, 'github', body, headers);
    const second = await receive(ctx, 'github', body, headers);

    expect(first.outcome).toBe('applied');
    expect(second).toMatchObject({ outcome: 'applied', duplicate: true });
    const count = await global.db.query(
      `SELECT COUNT(*)::int AS n FROM git_webhook_deliveries
        WHERE project_id = $1 AND delivery_id = $2`,
      [ctx.projectId, 'gh-duplicate']
    );
    expect(count.rows[0].n).toBe(1);
    expect((await readTicket(ticketId)).pr_state).toBe('open');
  });

  test('keeps the newer terminal state when an older delivery arrives later', async () => {
    await addRepo(ctx, 'github');
    const ticketId = await addTicket(ctx, {
      prUrl: `https://github.com/${GITHUB_REPO}/pull/42`,
      branch: 'feat/github',
    });

    const mergedBody = JSON.stringify(githubPayload({
      action: 'closed',
      merged: true,
      updated: '2026-12-01T12:00:00Z',
    }));
    const merged = await receive(
      ctx, 'github', mergedBody, githubHeaders(mergedBody, 'gh-merged')
    );
    expect(merged).toMatchObject({ outcome: 'applied', state: 'merged' });

    const openBody = JSON.stringify(githubPayload({
      action: 'reopened',
      updated: '2026-12-01T11:00:00Z',
    }));
    const stale = await receive(
      ctx, 'github', openBody, githubHeaders(openBody, 'gh-stale')
    );
    expect(stale).toMatchObject({ outcome: 'ignored', reason: 'stale_event' });
    expect((await readTicket(ticketId)).pr_state).toBe('merged');
  });

  test('serializes concurrent deliveries so the older event cannot win', async () => {
    await addRepo(ctx, 'github');
    const ticketId = await addTicket(ctx, {
      prUrl: `https://github.com/${GITHUB_REPO}/pull/42`,
      branch: 'feat/github',
    });

    const newerBody = JSON.stringify(githubPayload({
      action: 'closed',
      merged: true,
      updated: '2026-12-01T12:00:00Z',
    }));
    const olderBody = JSON.stringify(githubPayload({
      action: 'reopened',
      updated: '2026-12-01T11:00:00Z',
    }));

    await Promise.all([
      receive(ctx, 'github', olderBody, githubHeaders(olderBody, 'gh-race-old')),
      receive(ctx, 'github', newerBody, githubHeaders(newerBody, 'gh-race-new')),
    ]);

    expect((await readTicket(ticketId)).pr_state).toBe('merged');
    const old = await readDeliveries(ctx, 'gh-race-old');
    expect(['applied', 'ignored']).toContain(old.outcome);
  });

  test('does not bind a GitHub delivery to a GitLab ticket by branch', async () => {
    await addRepo(ctx, 'github');
    await addRepo(ctx, 'gitlab');
    const gitlabTicket = await addTicket(ctx, {
      prUrl: null,
      branch: 'feat/shared',
      prState: 'draft',
    });

    const body = JSON.stringify(githubPayload({
      action: 'closed',
      url: `https://github.com/${GITHUB_REPO}/pull/777`,
      branch: 'feat/shared',
    }));
    const result = await receive(
      ctx, 'github', body, githubHeaders(body, 'gh-cross-provider')
    );

    expect(result).toMatchObject({ outcome: 'ignored', reason: 'ticket_pr_mismatch' });
    expect((await readTicket(gitlabTicket)).pr_state).toBe('draft');
  });

  test('records invalid JSON as failed after a valid signature', async () => {
    await addRepo(ctx, 'github');
    const ticketId = await addTicket(ctx, {
      prUrl: `https://github.com/${GITHUB_REPO}/pull/42`,
      branch: 'feat/github',
    });
    const body = '{not-json';

    await expect(receive(
      ctx, 'github', body, githubHeaders(body, 'gh-invalid')
    )).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_JSON' });

    const delivery = await readDeliveries(ctx, 'gh-invalid');
    expect(delivery).toMatchObject({ outcome: 'failed', error_code: 'invalid_json' });
    expect((await readTicket(ticketId)).pr_state).toBe('draft');
  });

  test('ignores a delivery whose payload repository is not connected', async () => {
    await addRepo(ctx, 'github');
    const ticketId = await addTicket(ctx, {
      prUrl: `https://github.com/${GITHUB_REPO}/pull/42`,
      branch: 'feat/github',
    });
    const body = JSON.stringify(githubPayload({ repository: 'other/widgets' }));

    const result = await receive(
      ctx, 'github', body, githubHeaders(body, 'gh-other-repo')
    );

    expect(result).toMatchObject({ outcome: 'ignored', reason: 'repository_mismatch' });
    expect((await readTicket(ticketId)).pr_state).toBe('draft');
  });

  test('starts a manual fix from a changes-requested review with the review commit', async () => {
    await addRepo(ctx, 'github');
    await setFixLoopMode(ctx, 'manual');
    const commitId = 'b'.repeat(40);
    const ticketId = await addTicket(ctx, {
      prUrl: `https://github.com/${GITHUB_REPO}/pull/42`,
      branch: 'feat/github',
      reviewedSha: commitId,
    });
    const body = JSON.stringify(reviewPayload({ commitId }));

    const result = await receive(
      ctx, 'github', body, githubHeaders(body, 'gh-review', 'pull_request_review')
    );

    expect(result).toMatchObject({
      outcome: 'applied',
      state: 'changes_requested',
      ticketId: String(ticketId),
      fixRequestCreated: true,
    });
    expect(await readTicket(ticketId)).toMatchObject({
      status: 'in_progress',
      phase: 'in_progress',
      review_state: 'changes_requested',
      reviewed_sha: commitId,
      fix_branch: 'feat/github',
    });
    const requests = await readFixRequests(ticketId);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      source: 'human',
      branch: 'feat/github',
      reviewed_sha: commitId,
    });
    expect(requests[0].feedback).toContain('review requested changes');
    expect(requests[0].feedback).toContain('Please add input validation to the login form.');
    expect(requests[0].feedback).toContain(
      `https://github.com/${GITHUB_REPO}/pull/42`
    );
    expect(await readDeliveries(ctx, 'gh-review')).toMatchObject({
      outcome: 'applied',
      error_code: null,
      ticket_id: String(ticketId),
    });

    const notifications = await readNotifications(ctx, ticketId);
    expect(notifications).toHaveLength(2);
    expect(notifications.map(row => String(row.user_id)).sort())
      .toEqual([String(ctx.userId), String(ctx.memberId)].sort());
    expect(notifications[0]).toMatchObject({ type: 'git_review' });
    expect(notifications[0].payload).toEqual({
      provider: 'github',
      reviewUrl: `https://github.com/${GITHUB_REPO}/pull/42`,
      state: 'changes_requested',
      action: 'submitted',
      reason: null,
    });
  });

  test('starts a new fix from a second changes-requested review on a new commit', async () => {
    await addRepo(ctx, 'github');
    await setFixLoopMode(ctx, 'manual');
    const oldSha = 'd'.repeat(40);
    const newSha = 'e'.repeat(40);
    const ticketId = await addTicket(ctx, {
      prUrl: `https://github.com/${GITHUB_REPO}/pull/42`,
      branch: 'feat/github',
      reviewedSha: oldSha,
      reviewRound: 0,
    });
    await addAttempt(ctx, ticketId, {
      reviewedSha: oldSha,
      round: 0,
      completedAt: '2026-12-01T09:00:00Z',
    });
    const body = JSON.stringify(reviewPayload({
      commitId: newSha,
      headSha: newSha,
      submittedAt: '2026-12-01T12:00:00Z',
    }));

    const result = await receive(
      ctx, 'github', body, githubHeaders(body, 'gh-review-round2', 'pull_request_review')
    );

    expect(result).toMatchObject({
      outcome: 'applied',
      state: 'changes_requested',
      ticketId: String(ticketId),
      fixRequestCreated: true,
    });
    const requests = await readFixRequests(ticketId);
    expect(requests).toHaveLength(1);
    expect(requests[0].reviewed_sha).toBe(newSha);
    expect((await readTicket(ticketId)).reviewed_sha).toBe(newSha);
  });

  test('uses the completed attempt that matches the current review round', async () => {
    await addRepo(ctx, 'github');
    await setFixLoopMode(ctx, 'manual');
    const oldSha = 'd'.repeat(40);
    const newSha = 'f'.repeat(40);
    const ticketId = await addTicket(ctx, {
      prUrl: `https://github.com/${GITHUB_REPO}/pull/42`,
      branch: 'feat/github',
      reviewedSha: oldSha,
      reviewRound: 0,
    });
    await addAttempt(ctx, ticketId, {
      reviewedSha: oldSha,
      round: 0,
      completedAt: '2026-12-01T09:00:00Z',
    });
    await addAttempt(ctx, ticketId, {
      reviewedSha: newSha,
      round: 1,
      completedAt: '2026-12-01T12:00:00Z',
    });
    const body = JSON.stringify(reviewPayload({
      commitId: newSha,
      headSha: newSha,
      submittedAt: '2026-12-01T12:00:00Z',
    }));

    const result = await receive(
      ctx, 'github', body, githubHeaders(body, 'gh-review-round3', 'pull_request_review')
    );

    expect(result).toMatchObject({ outcome: 'applied', fixRequestCreated: true });
    const ticket = await readTicket(ticketId);
    expect(ticket.reviewed_sha).toBe(newSha);
    expect(ticket.review_round).toBe(1);
  });

  test('starts an automatic-project fix from a changes-requested review', async () => {
    await addRepo(ctx, 'github');
    await setFixLoopMode(ctx, 'auto');
    const commitId = 'b'.repeat(40);
    const ticketId = await addTicket(ctx, {
      prUrl: `https://github.com/${GITHUB_REPO}/pull/42`,
      branch: 'feat/github',
      reviewedSha: commitId,
    });
    const body = JSON.stringify(reviewPayload({ commitId }));

    const result = await receive(
      ctx, 'github', body, githubHeaders(body, 'gh-review-auto', 'pull_request_review')
    );

    expect(result).toMatchObject({
      outcome: 'applied',
      state: 'changes_requested',
      ticketId: String(ticketId),
      fixRequestCreated: true,
    });
    expect(await readFixRequests(ticketId)).toHaveLength(1);
    expect((await readTicket(ticketId)).status).toBe('in_progress');
  });

  test('notifies and ignores a changes-requested review when the fix loop is off', async () => {
    await addRepo(ctx, 'github');
    await setFixLoopMode(ctx, 'off');
    const commitId = 'b'.repeat(40);
    const ticketId = await addTicket(ctx, {
      prUrl: `https://github.com/${GITHUB_REPO}/pull/42`,
      branch: 'feat/github',
      reviewedSha: commitId,
    });
    const body = JSON.stringify(reviewPayload({ commitId }));

    const result = await receive(
      ctx, 'github', body, githubHeaders(body, 'gh-review-off', 'pull_request_review')
    );

    expect(result).toMatchObject({
      outcome: 'ignored',
      reason: 'fix_loop_off',
      ticketId: String(ticketId),
    });
    expect(await readTicket(ticketId)).toMatchObject({
      status: 'review',
      phase: 'review',
      review_state: 'none',
    });
    expect(await readFixRequests(ticketId)).toHaveLength(0);
    const notifications = await readNotifications(ctx, ticketId);
    expect(notifications).toHaveLength(2);
    expect(notifications[0].payload).toMatchObject({
      state: 'changes_requested',
      action: 'ignored',
      reason: 'fix_loop_off',
    });
  });

  test('notifies and ignores a changes-requested review without a review commit', async () => {
    await addRepo(ctx, 'github');
    await setFixLoopMode(ctx, 'manual');
    const ticketId = await addTicket(ctx, {
      prUrl: `https://github.com/${GITHUB_REPO}/pull/42`,
      branch: 'feat/github',
      reviewedSha: null,
    });
    const body = JSON.stringify(reviewPayload({ commitId: null }));

    const result = await receive(
      ctx, 'github', body, githubHeaders(body, 'gh-review-missing', 'pull_request_review')
    );

    expect(result).toMatchObject({
      outcome: 'ignored',
      reason: 'missing_review_head',
    });
    expect((await readTicket(ticketId)).status).toBe('review');
    expect(await readFixRequests(ticketId)).toHaveLength(0);
    const notifications = await readNotifications(ctx, ticketId);
    expect(notifications).toHaveLength(2);
    expect(notifications[0].payload).toMatchObject({
      reason: 'missing_review_head',
    });
  });

  test('notifies and ignores a changes-requested review outside the review state', async () => {
    await addRepo(ctx, 'github');
    await setFixLoopMode(ctx, 'manual');
    const commitId = 'b'.repeat(40);
    const ticketId = await addTicket(ctx, {
      prUrl: `https://github.com/${GITHUB_REPO}/pull/42`,
      branch: 'feat/github',
      status: 'in_progress',
      phase: 'in_progress',
      reviewedSha: commitId,
    });
    const body = JSON.stringify(reviewPayload({ commitId }));

    const result = await receive(
      ctx, 'github', body, githubHeaders(body, 'gh-review-state', 'pull_request_review')
    );

    expect(result).toMatchObject({
      outcome: 'ignored',
      reason: 'ticket_not_in_review',
    });
    expect(await readFixRequests(ticketId)).toHaveLength(0);
    const notifications = await readNotifications(ctx, ticketId);
    expect(notifications).toHaveLength(2);
    expect(notifications[0].payload).toMatchObject({
      reason: 'ticket_not_in_review',
    });
  });

  test('notifies and ignores a review whose base moved', async () => {
    await addRepo(ctx, 'github');
    await setFixLoopMode(ctx, 'manual');
    const ticketId = await addTicket(ctx, {
      prUrl: `https://github.com/${GITHUB_REPO}/pull/42`,
      branch: 'feat/github',
      reviewedSha: 'd'.repeat(40),
    });
    await addAttempt(ctx, ticketId, {
      reviewedSha: 'd'.repeat(40),
      round: 1,
      completedAt: '2026-12-01T13:00:00Z',
    });
    const body = JSON.stringify(reviewPayload({
      commitId: 'e'.repeat(40),
      submittedAt: '2026-12-01T12:00:00Z',
    }));

    const result = await receive(
      ctx, 'github', body, githubHeaders(body, 'gh-review-moved', 'pull_request_review')
    );

    expect(result).toMatchObject({
      outcome: 'ignored',
      reason: 'review_base_moved',
    });
    expect(await readFixRequests(ticketId)).toHaveLength(0);
    const notifications = await readNotifications(ctx, ticketId);
    expect(notifications).toHaveLength(2);
    expect(notifications[0].payload).toMatchObject({
      reason: 'review_base_moved',
    });
  });

  test('keeps an approved review audit-only without a notification', async () => {
    await addRepo(ctx, 'github');
    await setFixLoopMode(ctx, 'manual');
    const ticketId = await addTicket(ctx, {
      prUrl: `https://github.com/${GITHUB_REPO}/pull/42`,
      branch: 'feat/github',
      reviewedSha: 'b'.repeat(40),
    });
    const body = JSON.stringify(reviewPayload({
      state: 'approved',
      commitId: 'b'.repeat(40),
    }));

    const result = await receive(
      ctx, 'github', body, githubHeaders(body, 'gh-review-approved', 'pull_request_review')
    );

    expect(result).toMatchObject({
      outcome: 'ignored',
      reason: 'review_audit_only',
    });
    expect(await readFixRequests(ticketId)).toHaveLength(0);
    expect(await readNotifications(ctx, ticketId)).toHaveLength(0);
  });

  test('notifies the project audience when a merge is applied', async () => {
    await addRepo(ctx, 'github');
    const ticketId = await addTicket(ctx, {
      prUrl: `https://github.com/${GITHUB_REPO}/pull/42`,
      branch: 'feat/github',
    });
    const body = JSON.stringify(githubPayload({
      action: 'closed',
      merged: true,
      updated: '2026-12-01T13:00:00Z',
    }));

    const result = await receive(
      ctx, 'github', body, githubHeaders(body, 'gh-merge-notify')
    );

    expect(result).toMatchObject({ outcome: 'applied', state: 'merged' });
    expect((await readTicket(ticketId)).pr_state).toBe('merged');
    const notifications = await readNotifications(ctx, ticketId);
    expect(notifications).toHaveLength(2);
    expect(notifications[0].payload).toEqual({
      provider: 'github',
      reviewUrl: `https://github.com/${GITHUB_REPO}/pull/42`,
      state: 'merged',
      action: 'closed',
      reason: null,
    });
  });
  test('lists deliveries newest first with a cursor and audit fields only', async () => {
    await addRepo(ctx, 'github');
    const ticketId = await addTicket(ctx, {
      prUrl: `https://github.com/${GITHUB_REPO}/pull/42`,
      branch: 'feat/github',
    });

    const opened = JSON.stringify(githubPayload({ action: 'opened' }));
    await receive(ctx, 'github', opened, githubHeaders(opened, 'gh-list-1'));
    const synced = JSON.stringify(githubPayload({ action: 'synchronize' }));
    await receive(ctx, 'github', synced, githubHeaders(synced, 'gh-list-2'));

    const page = await GitWebhookService.listDeliveries(ctx.projectId, 'github', { limit: 1 });

    expect(page.provider).toBe('github');
    expect(page.hasMore).toBe(true);
    expect(page.deliveries).toHaveLength(1);
    expect(page.deliveries[0]).toMatchObject({
      deliveryId: 'gh-list-2',
      event: 'pull_request',
      outcome: 'applied',
      ticketId: String(ticketId),
    });
    expect(page.deliveries[0]).not.toHaveProperty('payloadSha256');
    expect(JSON.stringify(page)).not.toContain('payload_sha256');

    const next = await GitWebhookService.listDeliveries(ctx.projectId, 'github', {
      limit: 1,
      before: page.deliveries[0].id,
    });
    expect(next.deliveries.map(row => row.deliveryId)).toEqual(['gh-list-1']);
    expect(next.hasMore).toBe(false);
  });

  test('NFR2: scopes the listing to the project and its repository', async () => {
    const other = await createProject();
    try {
      const otherRepo = await addRepo(other, 'github');
      await global.db.query(
        `INSERT INTO git_webhook_deliveries
           (repo_id, project_id, provider, delivery_id, event, outcome, payload_sha256)
         VALUES ($1, $2, 'github', 'other-1', 'pull_request', 'applied', $3)`,
        [otherRepo, other.projectId, 'b'.repeat(64)]
      );

      const repoId = await addRepo(ctx, 'github');
      await global.db.query(
        `INSERT INTO git_webhook_deliveries
           (repo_id, project_id, provider, delivery_id, event, outcome, payload_sha256)
         VALUES ($1, $2, 'github', 'active-1', 'pull_request', 'applied', $3)`,
        [repoId, ctx.projectId, 'a'.repeat(64)]
      );

      const page = await GitWebhookService.listDeliveries(ctx.projectId, 'github', { limit: 10 });
      const otherPage = await GitWebhookService.listDeliveries(other.projectId, 'github', { limit: 10 });

      expect(page.deliveries.map(row => row.deliveryId)).toEqual(['active-1']);
      expect(otherPage.deliveries.map(row => row.deliveryId)).toEqual(['other-1']);
    } finally {
      await cleanup(other);
    }
  });

  test('FR1: filters the listing by outcome, event and ticket in the database', async () => {
    const repoId = await addRepo(ctx, 'github');
    const ticketId = await addTicket(ctx, {
      prUrl: `https://github.com/${GITHUB_REPO}/pull/42`,
      branch: 'feat/github',
    });
    const insert = (deliveryId, event, outcome, ticket) => global.db.query(
      `INSERT INTO git_webhook_deliveries
         (repo_id, project_id, provider, delivery_id, event, outcome, ticket_id, payload_sha256)
       VALUES ($1, $2, 'github', $3, $4, $5, $6, $7)`,
      [repoId, ctx.projectId, deliveryId, event, outcome, ticket, 'a'.repeat(64)]
    );
    await insert('filter-1', 'pull_request', 'applied', ticketId);
    await insert('filter-2', 'pull_request_review', 'ignored', ticketId);
    await insert('filter-3', 'pull_request', 'applied', null);

    const ignored = await GitWebhookService.listDeliveries(
      ctx.projectId, 'github', { outcome: 'ignored' }
    );
    expect(ignored.deliveries.map(row => row.deliveryId)).toEqual(['filter-2']);

    const reviews = await GitWebhookService.listDeliveries(
      ctx.projectId, 'github', { event: 'pull_request_review' }
    );
    expect(reviews.deliveries.map(row => row.deliveryId)).toEqual(['filter-2']);

    const ticketRows = await GitWebhookService.listDeliveries(
      ctx.projectId, 'github', { ticketId: String(ticketId) }
    );
    expect(ticketRows.deliveries.map(row => row.deliveryId)).toEqual(['filter-2', 'filter-1']);

    const combined = await GitWebhookService.listDeliveries(
      ctx.projectId, 'github',
      { outcome: 'applied', event: 'pull_request', ticketId: String(ticketId) }
    );
    expect(combined.deliveries.map(row => row.deliveryId)).toEqual(['filter-1']);
    expect(combined.hasMore).toBe(false);

    const none = await GitWebhookService.listDeliveries(
      ctx.projectId, 'github', { outcome: 'failed' }
    );
    expect(none.deliveries).toEqual([]);
    expect(none.hasMore).toBe(false);

    const firstPage = await GitWebhookService.listDeliveries(
      ctx.projectId, 'github', { event: 'pull_request', limit: 1 }
    );
    expect(firstPage.hasMore).toBe(true);
    const secondPage = await GitWebhookService.listDeliveries(
      ctx.projectId, 'github',
      { event: 'pull_request', limit: 1, before: firstPage.deliveries[0].id }
    );
    expect(secondPage.deliveries.map(row => row.deliveryId)).toEqual(['filter-1']);
    expect(secondPage.hasMore).toBe(false);
  });
});
