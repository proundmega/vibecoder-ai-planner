const crypto = require('crypto');

const contract = require('../providers/git/GitProvider');
const github = require('../providers/git/github');
const gitlab = require('../providers/git/gitlab');

function sign(secret, body) {
  return `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
}

function githubPayload({ action = 'opened', draft = false, merged = false, state = 'open' } = {}) {
  return {
    action,
    repository: { full_name: 'acme/widgets' },
    pull_request: {
      number: 42,
      html_url: 'https://github.com/acme/widgets/pull/42',
      state,
      draft,
      merged,
      updated_at: '2026-11-30T10:00:00Z',
      head: { ref: 'feat/login', sha: 'head-sha' },
      base: { ref: 'master' },
    },
  };
}

function gitlabPayload({ action = 'open', draft = false, workInProgress = false, state = null } = {}) {
  return {
    object_kind: 'merge_request',
    project: { path_with_namespace: 'group/sub/app' },
    object_attributes: {
      action,
      ...(state ? { state } : {}),
      iid: 7,
      url: 'https://gitlab.example.com/group/sub/app/-/merge_requests/7',
      draft,
      work_in_progress: workInProgress,
      updated_at: '2026-11-30T11:00:00Z',
      source_branch: 'feat/login',
      target_branch: 'master',
      last_commit: { id: 'reviewed-sha' },
    },
  };
}

describe('GitHub webhook contract', () => {
  const provider = github.createProvider('token');
  const secret = 'super-secret';
  const body = JSON.stringify(githubPayload());
  const headers = { 'x-github-event': 'pull_request', 'x-github-delivery': 'delivery-1' };

  it('verifies only a valid sha256 HMAC of the raw body', () => {
    const signature = sign(secret, body);
    expect(provider.verifyWebhook({ ...headers, 'X-Hub-Signature-256': signature }, body, secret)).toBe(true);
    expect(provider.verifyWebhook({ 'x-hub-signature-256': `sha256=${'0'.repeat(64)}` }, body, secret)).toBe(false);
    expect(provider.verifyWebhook({ 'x-hub-signature-256': sign(secret, `${body} `) }, body, secret)).toBe(false);
    expect(provider.verifyWebhook({}, body, secret)).toBe(false);
    expect(provider.verifyWebhook({ 'x-hub-signature-256': 'sha256=zz' }, body, secret)).toBe(false);
    expect(provider.verifyWebhook({ 'x-hub-signature-256': signature }, body, '')).toBe(false);
  });

  it('maps pull_request lifecycle to open/draft/merged/closed', () => {
    const normalize = payload => provider.normalizeWebhookEvent(headers, payload);
    expect(normalize(githubPayload())).toMatchObject({
      state: 'open', deliveryId: 'delivery-1', reviewedSha: 'head-sha',
    });
    expect(normalize(githubPayload({ draft: true }))).toMatchObject({ state: 'draft' });
    expect(normalize(githubPayload({ action: 'converted_to_draft', draft: true }))).toMatchObject({ state: 'draft' });
    expect(normalize(githubPayload({ action: 'synchronize', draft: true }))).toMatchObject({ state: 'draft' });
    expect(normalize(githubPayload({ action: 'reopened' }))).toMatchObject({ state: 'open' });
    expect(normalize(githubPayload({ action: 'ready_for_review' }))).toMatchObject({ state: 'open' });
    expect(normalize(githubPayload({ action: 'synchronize' }))).toMatchObject({ state: 'open' });
    expect(normalize(githubPayload({ action: 'closed', merged: true }))).toMatchObject({ state: 'merged' });
    expect(normalize(githubPayload({ action: 'closed' }))).toMatchObject({ state: 'closed' });
    expect(normalize(githubPayload({ action: 'edited' }))).toBeNull();
  });

  it('never reopens a closed or merged PR on a later sync or edit', () => {
    const normalize = payload => provider.normalizeWebhookEvent(headers, payload);
    expect(normalize(githubPayload({ action: 'synchronize', state: 'closed' }))).toBeNull();
    expect(normalize(githubPayload({ action: 'ready_for_review', state: 'closed' }))).toBeNull();
    expect(normalize(githubPayload({ action: 'synchronize', state: 'closed', merged: true })))
      .toBeNull();
    expect(normalize(githubPayload({ action: 'converted_to_draft', state: 'closed', draft: true })))
      .toBeNull();
    expect(normalize(githubPayload({ action: 'reopened', state: 'open' })))
      .toMatchObject({ state: 'open' });
    expect(normalize(githubPayload({ action: 'reopened', state: 'closed' }))).toBeNull();
    expect(normalize(githubPayload({ action: 'closed', state: 'closed', merged: true })))
      .toMatchObject({ state: 'merged' });
  });

  it('uses review.commit_id as reviewedSha, never the newer head', () => {
    const reviewHeaders = { ...headers, 'x-github-event': 'pull_request_review' };
    const payload = {
      ...githubPayload(),
      action: 'submitted',
      review: {
        state: 'changes_requested',
        commit_id: 'old-sha',
        body: 'Add validation to the login form.',
        submitted_at: '2026-11-30T09:00:00Z',
      },
    };
    expect(provider.normalizeWebhookEvent(reviewHeaders, payload)).toMatchObject({
      state: 'review',
      reviewDecision: 'changes_requested',
      reviewedSha: 'old-sha',
      headSha: 'head-sha',
      reviewBody: 'Add validation to the login form.',
    });
    expect(provider.normalizeWebhookEvent(reviewHeaders, {
      ...payload, review: { state: 'commented', commit_id: 'x' },
    })).toMatchObject({ reviewDecision: 'commented' });
    expect(provider.normalizeWebhookEvent(reviewHeaders, {
      ...payload, review: { state: 'pending', commit_id: 'x' },
    })).toBeNull();
  });

  it('falls back to owner.login/name and ignores unknown events', () => {
    const payload = githubPayload();
    delete payload.repository.full_name;
    payload.repository.owner = { login: 'acme' };
    payload.repository.name = 'widgets';
    expect(provider.normalizeWebhookEvent(headers, payload))
      .toMatchObject({ repository: 'acme/widgets' });
    expect(provider.normalizeWebhookEvent({ 'x-github-event': 'push' }, payload)).toBeNull();
    expect(provider.normalizeWebhookEvent({}, payload)).toBeNull();
  });
});

describe('GitLab webhook contract', () => {
  const provider = gitlab.createProvider({ baseUrl: 'https://gitlab.example.com', credential: 'token' });
  const headers = { 'x-gitlab-event': 'Merge Request Hook', 'x-gitlab-event-uuid': 'gitlab-1' };

  it('verifies the shared token', () => {
    expect(provider.verifyWebhook({ 'x-gitlab-token': 'token' }, '', 'token')).toBe(true);
    expect(provider.verifyWebhook({ 'x-gitlab-token': 'nope' }, '', 'token')).toBe(false);
    expect(provider.verifyWebhook({}, '', 'token')).toBe(false);
    expect(provider.verifyWebhook({ 'x-gitlab-token': 'token' }, '', '')).toBe(false);
  });

  it('maps merge request actions, drafts and the review commit', () => {
    const normalize = payload => provider.normalizeWebhookEvent(headers, payload);
    expect(normalize(gitlabPayload())).toMatchObject({
      state: 'open', repository: 'group/sub/app', number: 7, reviewedSha: 'reviewed-sha', deliveryId: 'gitlab-1',
    });
    expect(normalize(gitlabPayload({ action: 'update', draft: true }))).toMatchObject({ state: 'draft' });
    expect(normalize(gitlabPayload({ action: 'update', workInProgress: true }))).toMatchObject({ state: 'draft' });
    expect(normalize(gitlabPayload({ action: 'reopen', draft: true }))).toMatchObject({ state: 'draft' });
    expect(normalize(gitlabPayload({ action: 'update' }))).toMatchObject({ state: 'open' });
    const fallback = gitlabPayload({ action: 'update' });
    fallback.object_attributes.last_commit = {};
    fallback.merge_request = { last_commit: { id: 'mr-sha' } };
    expect(normalize(fallback)).toMatchObject({ reviewedSha: 'mr-sha' });
    expect(normalize(gitlabPayload({ action: 'merge' }))).toMatchObject({ state: 'merged' });
    expect(normalize(gitlabPayload({ action: 'close' }))).toMatchObject({ state: 'closed' });
  });

  it('never reopens a closed or merged MR on a later edit', () => {
    const normalize = payload => provider.normalizeWebhookEvent(headers, payload);
    expect(normalize(gitlabPayload({ action: 'update', state: 'closed' }))).toBeNull();
    expect(normalize(gitlabPayload({ action: 'update', state: 'merged' }))).toBeNull();
    expect(normalize(gitlabPayload({ action: 'update', state: 'closed', draft: true }))).toBeNull();
    expect(normalize(gitlabPayload({ action: 'update', state: 'opened' })))
      .toMatchObject({ state: 'open' });
    expect(normalize(gitlabPayload({ action: 'reopen', state: 'closed' }))).toBeNull();
    expect(normalize(gitlabPayload({ action: 'reopen', state: 'merged' }))).toBeNull();
    expect(normalize(gitlabPayload({ action: 'close', state: 'closed' })))
      .toMatchObject({ state: 'closed' });
    expect(normalize(gitlabPayload({ action: 'merge', state: 'merged' })))
      .toMatchObject({ state: 'merged' });
  });

  it('maps approval actions to review, with unapproved as a comment', () => {
    expect(provider.normalizeWebhookEvent(headers, gitlabPayload({ action: 'approved' })))
      .toMatchObject({ state: 'review', reviewDecision: 'approved' });
    expect(provider.normalizeWebhookEvent(headers, gitlabPayload({ action: 'unapproved' })))
      .toMatchObject({ state: 'review', reviewDecision: 'commented' });
  });

  it('ignores other hooks and malformed payloads', () => {
    expect(provider.normalizeWebhookEvent({ 'x-gitlab-event': 'Push Hook' }, gitlabPayload()))
      .toBeNull();
    expect(provider.normalizeWebhookEvent(headers, { object_kind: 'push' })).toBeNull();
  });
});

describe('webhook ingestion gate', () => {
  it('requires the capability flag and both contract methods', () => {
    expect(contract.supportsWebhookIngestion(github.createProvider('token'))).toBe(true);
    expect(contract.supportsWebhookIngestion(gitlab.createProvider({
      baseUrl: 'https://gitlab.example.com', credential: 'token',
    }))).toBe(true);
    expect(contract.getCapabilities('local').supportsWebhooks).toBe(false);
    const partial = { capabilities: { supportsWebhooks: true }, verifyWebhook() {} };
    expect(contract.supportsWebhookIngestion(partial)).toBe(false);
    expect(contract.supportsWebhookIngestion({ ...partial, normalizeWebhookEvent() {} })).toBe(true);
    expect(contract.supportsWebhookIngestion({
      capabilities: { supportsWebhooks: false },
      verifyWebhook() {},
      normalizeWebhookEvent() {},
    })).toBe(false);
  });
});
