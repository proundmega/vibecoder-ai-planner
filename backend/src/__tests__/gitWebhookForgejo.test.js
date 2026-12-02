const crypto = require('crypto');

const forgejo = require('../providers/git/forgejo');

function sign(secret, body) {
  return crypto.createHmac('sha256', secret).update(body).digest('hex');
}

const pullRequest = {
  number: 5,
  html_url: 'https://git.example.test/team/app/pulls/5',
  draft: false,
  work_in_progress: false,
  merged: false,
  state: 'open',
  updated_at: '2026-11-30T12:00:00Z',
  head: { ref: 'vibecode/ticket-1', sha: 'head-sha' },
  base: { ref: 'main' },
};

const repository = {
  full_name: 'team/app',
  owner: { login: 'team' },
  name: 'app',
};

function pullRequestPayload({ action = 'opened', ...overrides } = {}) {
  return {
    action,
    number: 5,
    pull_request: { ...pullRequest, ...overrides },
    repository,
  };
}

function reviewPayload({ type = 'pull_request_review_rejected' } = {}) {
  return {
    action: 'reviewed',
    number: 5,
    commit_id: 'reviewed-sha',
    review: { type, state: 'REQUEST_CHANGES', commit_id: 'newer-head-sha' },
    pull_request: pullRequest,
    repository,
  };
}

describe('Forgejo/Gitea webhook contract', () => {
  const secret = 'super-secret';
  const body = JSON.stringify(pullRequestPayload());
  const forgejoProvider = forgejo.createProvider(
    { baseUrl: 'https://git.example.test', credential: 'token' }, 'forgejo'
  );
  const giteaProvider = forgejo.createProvider(
    { baseUrl: 'https://git.example.test', credential: 'token' }, 'gitea'
  );
  const headers = {
    'x-forgejo-event': 'pull_request',
    'x-forgejo-delivery': 'delivery-1',
    'x-forgejo-signature': sign(secret, body),
  };

  it('verifies the hex HMAC from Forgejo and Gitea headers', () => {
    expect(forgejoProvider.verifyWebhook(headers, body, secret)).toBe(true);
    expect(giteaProvider.verifyWebhook({
      'x-gitea-signature': sign(secret, body),
    }, body, secret)).toBe(true);
    expect(forgejoProvider.verifyWebhook({
      'x-gitea-signature': sign(secret, body),
    }, body, secret)).toBe(true);
    expect(forgejoProvider.verifyWebhook({
      ...headers, 'x-forgejo-signature': sign(secret, `${body} `),
    }, body, secret)).toBe(false);
    expect(forgejoProvider.verifyWebhook({}, body, secret)).toBe(false);
    expect(forgejoProvider.verifyWebhook(headers, body, '')).toBe(false);
  });

  it('maps pull_request lifecycle, edits and draft toggles', () => {
    const normalize = payload => forgejoProvider.normalizeWebhookEvent(headers, payload);
    expect(normalize(pullRequestPayload())).toMatchObject({
      state: 'open', deliveryId: 'delivery-1', reviewedSha: 'head-sha',
    });
    expect(normalize(pullRequestPayload({ action: 'reopened' }))).toMatchObject({ state: 'open' });
    expect(normalize(pullRequestPayload({ action: 'edited', draft: true }))).toMatchObject({ state: 'draft' });
    expect(normalize(pullRequestPayload({ action: 'edited' }))).toMatchObject({ state: 'open' });
    // Older Gitea/Forgejo servers used work_in_progress before draft;
    // Forgejo 9.0.3 sends draft only.
    expect(normalize(pullRequestPayload({
      action: 'edited', draft: false, work_in_progress: true,
    }))).toMatchObject({ state: 'draft' });
    expect(normalize(pullRequestPayload({ action: 'synchronized', draft: true }))).toMatchObject({ state: 'draft' });
    expect(normalize(pullRequestPayload({ action: 'closed', merged: true }))).toMatchObject({ state: 'merged' });
    expect(normalize(pullRequestPayload({ action: 'closed' }))).toMatchObject({ state: 'closed' });
    expect(normalize(pullRequestPayload({ action: 'pinned' }))).toBeNull();
  });

  it('ignores edits and syncs on a closed or merged pull request', () => {
    const normalize = payload => forgejoProvider.normalizeWebhookEvent(headers, payload);
    expect(normalize(pullRequestPayload({ action: 'edited', state: 'closed' }))).toBeNull();
    expect(normalize(pullRequestPayload({
      action: 'edited', state: 'closed', merged: true,
    }))).toBeNull();
    expect(normalize(pullRequestPayload({
      action: 'synchronized', state: 'closed',
    }))).toBeNull();
    // The explicit closed action still reports the terminal state.
    expect(normalize(pullRequestPayload({
      action: 'closed', state: 'closed', merged: true,
    }))).toMatchObject({ state: 'merged' });
  });

  it('maps a pull_request_sync event or event-type to open or draft', () => {
    const syncHeaders = { ...headers, 'x-forgejo-event': 'pull_request_sync' };
    expect(forgejoProvider.normalizeWebhookEvent(syncHeaders, pullRequestPayload()))
      .toMatchObject({ state: 'open', action: 'opened' });
    expect(forgejoProvider.normalizeWebhookEvent(syncHeaders, pullRequestPayload({ draft: true })))
      .toMatchObject({ state: 'draft' });
    // Forgejo 9.0.3 keeps X-Forgejo-Event=pull_request and moves sync to the type.
    const realHeaders = { ...headers, 'x-forgejo-event-type': 'pull_request_sync' };
    expect(forgejoProvider.normalizeWebhookEvent(realHeaders, pullRequestPayload({
      action: 'synchronized', draft: true,
    }))).toMatchObject({ state: 'draft', action: 'synchronized' });
  });

  it('uses the top-level commit_id for a rejected review', () => {
    const reviewHeaders = {
      ...headers,
      'x-forgejo-event': 'pull_request_review',
      'x-forgejo-event-type': 'pull_request_review_rejected',
    };
    const review = reviewPayload();
    review.review.content = 'needs work';
    expect(forgejoProvider.normalizeWebhookEvent(reviewHeaders, review))
      .toMatchObject({
        state: 'review',
        reviewDecision: 'changes_requested',
        reviewedSha: 'reviewed-sha',
        headSha: 'head-sha',
        reviewBody: 'needs work',
      });
  });

  it('reads approved/commented reviews from review.type or review.state', () => {
    const reviewHeaders = { ...headers, 'x-forgejo-event': 'pull_request_review' };
    expect(forgejoProvider.normalizeWebhookEvent(
      reviewHeaders, reviewPayload({ type: 'pull_request_review_approved' })
    )).toMatchObject({ reviewDecision: 'approved' });
    expect(forgejoProvider.normalizeWebhookEvent(
      reviewHeaders, reviewPayload({ type: 'pull_request_review_comment' })
    )).toMatchObject({ reviewDecision: 'commented' });
    const stateOnly = reviewPayload();
    stateOnly.review = { state: 'APPROVED' };
    expect(forgejoProvider.normalizeWebhookEvent(reviewHeaders, stateOnly))
      .toMatchObject({ reviewDecision: 'approved' });
  });

  it('handles the real 9.0.3 review headers and empty top-level commit_id', () => {
    // Captured from Forgejo 9.0.3: event/type are pull_request_rejected /
    // pull_request_review_rejected and commit_id is "" (review.commit_id is
    // not sent), so reviewedSha must be null and the receiver falls back to
    // tickets.reviewed_sha.
    const realHeaders = {
      ...headers,
      'x-forgejo-event': 'pull_request_rejected',
      'x-forgejo-event-type': 'pull_request_review_rejected',
    };
    const realBody = {
      action: 'reviewed',
      number: 1,
      commit_id: '',
      review: { type: 'pull_request_review_rejected', content: 'needs work' },
      pull_request: pullRequest,
      repository,
    };
    expect(forgejoProvider.normalizeWebhookEvent(realHeaders, realBody)).toMatchObject({
      state: 'review',
      reviewDecision: 'changes_requested',
      reviewedSha: null,
    });
    expect(forgejoProvider.normalizeWebhookEvent({
      ...realHeaders,
      'x-forgejo-event': 'pull_request_approved',
      'x-forgejo-event-type': '',
    }, { ...realBody, review: { type: 'pull_request_review_approved' } }))
      .toMatchObject({ reviewDecision: 'approved' });
  });

  it('ignores PR conversation comments sent as issue_comment', () => {
    // Forgejo 9.0.3: a conversation comment is X-Forgejo-Event: issue_comment
    // with X-Forgejo-Event-Type: pull_request_comment.
    const commentHeaders = {
      ...headers,
      'x-forgejo-event': 'issue_comment',
      'x-forgejo-event-type': 'pull_request_comment',
    };
    const comment = {
      action: 'created',
      issue: { number: 5, pull_request: { merged: false } },
      comment: { body: 'nice' },
      repository,
    };
    expect(forgejoProvider.normalizeWebhookEvent(commentHeaders, comment)).toBeNull();
    expect(forgejoProvider.normalizeWebhookEvent({
      ...commentHeaders, 'x-forgejo-event-type': '',
    }, comment)).toBeNull();
  });

  it('accepts a comment-only review from the pull_request_comment event header', () => {
    // X-Forgejo-Event: pull_request_comment is a review with no verdict; the
    // pull_request_comment event type is the conversation comment above.
    const commentReviewHeaders = {
      ...headers,
      'x-forgejo-event': 'pull_request_comment',
      'x-forgejo-event-type': 'pull_request_review_comment',
    };
    const payload = {
      action: 'reviewed',
      number: 5,
      commit_id: 'reviewed-sha',
      review: { type: 'pull_request_review_comment', content: 'nit' },
      pull_request: { ...pullRequest },
      repository,
    };
    expect(forgejoProvider.normalizeWebhookEvent(commentReviewHeaders, payload))
      .toMatchObject({ state: 'review', reviewDecision: 'commented' });

    // The event header alone decides when the type is empty and review.type
    // is absent; removing the header fallback must fail this case.
    const headerOnly = { ...payload };
    delete headerOnly.review;
    expect(forgejoProvider.normalizeWebhookEvent({
      ...headers,
      'x-forgejo-event': 'pull_request_comment',
      'x-forgejo-event-type': '',
    }, headerOnly)).toMatchObject({ state: 'review', reviewDecision: 'commented' });
  });

  it('accepts Gitea headers, a missing full_name and ignores other events', () => {
    const giteaHeaders = {
      'x-gitea-event': 'pull_request',
      'x-gitea-delivery': 'gitea-1',
    };
    const payload = pullRequestPayload();
    payload.repository = { ...repository };
    delete payload.repository.full_name;
    expect(giteaProvider.normalizeWebhookEvent(giteaHeaders, payload)).toMatchObject({
      repository: 'team/app', deliveryId: 'gitea-1',
    });
    expect(forgejoProvider.normalizeWebhookEvent({ 'x-forgejo-event': 'push' }, payload))
      .toBeNull();
    expect(forgejoProvider.normalizeWebhookEvent(headers, null)).toBeNull();
  });
});
