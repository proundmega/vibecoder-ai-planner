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
  const project = await global.db.query(
    `INSERT INTO projects (name, owner_id) VALUES ($1, $2) RETURNING id`,
    [`Webhook B2b ${stamp}`, user.rows[0].id]
  );
  return {
    userId: user.rows[0].id,
    projectId: project.rows[0].id,
  };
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
} = {}) {
  const result = await global.db.query(
    `INSERT INTO tickets
       (project_id, title, description, status, phase, branch_name, pr_url,
        pr_state, reviewed_sha, owner_id)
     VALUES ($1, 'Webhook ticket', 'test', $2, $3, $4, $5, $6, $7, $8)
     RETURNING id`,
    [ctx.projectId, status, phase, branch, prUrl, prState, HEAD, ctx.userId]
  );
  return result.rows[0].id;
}

async function cleanup(ctx) {
  await global.db.query('DELETE FROM git_webhook_deliveries WHERE project_id = $1', [ctx.projectId]);
  await global.db.query('DELETE FROM project_repos WHERE project_id = $1', [ctx.projectId]);
  await global.db.query('DELETE FROM tickets WHERE project_id = $1', [ctx.projectId]);
  await global.db.query('DELETE FROM projects WHERE id = $1', [ctx.projectId]);
  await global.db.query('DELETE FROM users WHERE id = $1', [ctx.userId]);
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
    'SELECT pr_state, status, phase FROM tickets WHERE id = $1',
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

  test('records a changes-requested review as an audit-only pending handoff', async () => {
    await addRepo(ctx, 'github');
    const ticketId = await addTicket(ctx, {
      prUrl: `https://github.com/${GITHUB_REPO}/pull/42`,
      branch: 'feat/github',
    });
    const body = JSON.stringify({
      action: 'submitted',
      repository: { full_name: GITHUB_REPO },
      review: {
        state: 'changes_requested',
        commit_id: 'b'.repeat(40),
        submitted_at: '2026-12-01T10:00:00Z',
      },
      pull_request: {
        number: 42,
        html_url: `https://github.com/${GITHUB_REPO}/pull/42`,
        updated_at: '2026-12-01T10:00:00Z',
        head: { ref: 'feat/github', sha: HEAD },
        base: { ref: 'main' },
      },
    });

    const result = await receive(
      ctx, 'github', body, githubHeaders(body, 'gh-review', 'pull_request_review')
    );

    expect(result).toMatchObject({
      outcome: 'ignored',
      reason: 'fix_handoff_pending',
      ticketId: String(ticketId),
    });
    expect((await readTicket(ticketId)).pr_state).toBe('draft');
  });
});
