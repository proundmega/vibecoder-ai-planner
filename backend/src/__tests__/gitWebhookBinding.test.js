const crypto = require('crypto');

jest.mock('../db', () => ({
  pool: {
    query: jest.fn(),
    connect: jest.fn(),
  },
}));
jest.mock('../utils/crypto', () => ({
  decrypt: jest.fn(value => String(value).replace(/^enc:/, '')),
  encrypt: jest.fn(value => `enc:${value}`),
}));
jest.mock('../utils/logger', () => ({
  warn: jest.fn(), info: jest.fn(), error: jest.fn(),
}));
jest.mock('../services/FixDispatchService', () => ({
  assertCanCreate: jest.fn(),
}));
jest.mock('../services/FixRequestService', () => ({
  createOrEnsureWithClient: jest.fn(),
}));
jest.mock('../services/NotificationService', () => ({
  createForGitEvent: jest.fn(),
}));
jest.mock('../services/MergeQueueService', () => ({
  reconcileStale: jest.fn(),
}));
jest.mock('../services/QaVerificationService', () => ({
  enqueueForTicket: jest.fn().mockResolvedValue(null),
}));

const { pool } = require('../db');
const QaVerificationService = require('../services/QaVerificationService');
const {
  GitWebhookService,
  normalizeUrlKey,
} = require('../services/GitWebhookService');
const FixDispatchService = require('../services/FixDispatchService');
const FixRequestService = require('../services/FixRequestService');
const NotificationService = require('../services/NotificationService');
const MergeQueueService = require('../services/MergeQueueService');
const logger = require('../utils/logger');
const { ConflictError } = require('../errors/HttpError');

const SECRET = 'super-secret';
const HEAD = 'a'.repeat(40);
const REPO = {
  id: 7,
  project_id: 1,
  provider: 'github',
  repo_url: 'https://github.com/acme/widgets.git',
  provider_base_url: null,
  auth_mode: 'pat',
  webhook_secret_encrypted: `enc:${SECRET}`,
};
const TICKET = {
  id: 42,
  project_id: 1,
  status: 'review',
  phase: 'review',
  pr_state: 'draft',
  pr_url: 'https://github.com/acme/widgets/pull/42',
  branch_name: 'feat/login',
};

function pullBody({
  action = 'opened',
  merged = false,
  draft = false,
  updated = '2026-12-01T12:00:00Z',
  url = 'https://github.com/acme/widgets/pull/42',
  branch = 'feat/login',
  repository = 'acme/widgets',
  number = 42,
} = {}) {
  return JSON.stringify({
    action,
    repository: { full_name: repository },
    pull_request: {
      number,
      html_url: url,
      draft,
      merged,
      updated_at: updated,
      head: { ref: branch, sha: HEAD },
      base: { ref: 'main' },
    },
  });
}

function reviewBody(decision = 'changes_requested', {
  commitId = 'b'.repeat(40),
  body = 'Please add input validation.\nUse the existing helper.',
  headSha = commitId || HEAD,
} = {}) {
  return JSON.stringify({
    action: 'submitted',
    repository: { full_name: 'acme/widgets' },
    review: {
      state: decision,
      commit_id: commitId,
      body,
      submitted_at: '2026-12-01T12:00:00Z',
    },
    pull_request: {
      number: 42,
      html_url: 'https://github.com/acme/widgets/pull/42',
      updated_at: '2026-12-01T12:00:00Z',
      head: { ref: 'feat/login', sha: headSha },
      base: { ref: 'main' },
    },
  });
}

const GITLAB_URL = 'https://gitlab.example.com/acme/widgets/-/merge_requests/42';

function gitlabBody({ action = 'open', state = 'opened', updated = '2026-12-01T12:00:00Z' } = {}) {
  return JSON.stringify({
    object_kind: 'merge_request',
    project: { path_with_namespace: 'acme/widgets' },
    object_attributes: {
      action,
      state,
      iid: 42,
      url: GITLAB_URL,
      updated_at: updated,
      source_branch: 'feat/login',
      target_branch: 'main',
      last_commit: { id: HEAD },
    },
  });
}

function gitlabHeaders(body, { event = 'Merge Request Hook', delivery = 'gitlab-1' } = {}) {
  return {
    'x-gitlab-event': event,
    'x-gitlab-event-uuid': delivery,
    'x-gitlab-token': SECRET,
  };
}

function headers(body, { event = 'pull_request', delivery = 'delivery-1' } = {}) {
  return {
    'x-github-event': event,
    'x-github-delivery': delivery,
    'x-hub-signature-256': `sha256=${crypto.createHmac('sha256', SECRET).update(body).digest('hex')}`,
  };
}

function makeDb({
  repo = { ...REPO },
  tickets = [{ ...TICKET }],
  deliveries = [],
  latestAttempt = null,
  failDeliveryRead = false,
} = {}) {
  const state = {
    repo,
    tickets: tickets.map(ticket => ({ ...ticket })),
    deliveries: deliveries.map(delivery => ({ ...delivery })),
    latestAttempt,
    failTicketUpdate: false,
    failAppliedUpdate: false,
    nextDeliveryId: 100,
  };

  let snapshot = null;

  function insertDelivery(params) {
    const [repoId, projectId, provider, deliveryId, event, action, reviewNumber, eventAt, payloadSha] = params;
    const exists = state.deliveries.find(delivery => (
      String(delivery.repo_id) === String(repoId) && delivery.delivery_id === deliveryId
    ));
    if (exists) return [];
    const row = {
      id: state.nextDeliveryId++,
      repo_id: repoId,
      project_id: projectId,
      provider,
      delivery_id: deliveryId,
      event,
      action,
      outcome: 'received',
      ticket_id: null,
      review_number: reviewNumber,
      event_at: eventAt,
      payload_sha256: payloadSha,
      error_code: null,
      received_at: new Date(),
      processed_at: null,
    };
    state.deliveries.push(row);
    return [row];
  }

  async function execute(sql, params = []) {
    const text = String(sql).trim();

    if (/^BEGIN$/i.test(text)) {
      snapshot = {
        tickets: state.tickets.map(ticket => ({ ...ticket })),
        deliveries: state.deliveries.map(delivery => ({ ...delivery })),
      };
      return { rows: [] };
    }
    if (/^ROLLBACK$/i.test(text)) {
      if (snapshot) {
        state.tickets = snapshot.tickets;
        state.deliveries = snapshot.deliveries;
      }
      snapshot = null;
      return { rows: [] };
    }
    if (/^COMMIT$/i.test(text)) {
      snapshot = null;
      return { rows: [] };
    }

    if (text.includes('FROM project_repos')) {
      return { rows: state.repo ? [state.repo] : [] };
    }

    if (text.includes('INSERT INTO git_webhook_deliveries')) {
      return { rows: insertDelivery(params) };
    }

    if (text.includes('FROM ticket_review_attempts')) {
      if (text.includes('reviewed_sha = $2')) {
        return {
          rows: state.latestAttempt
            && String(state.latestAttempt.reviewed_sha).toLowerCase() === String(params[1]).toLowerCase()
            ? [{ ...state.latestAttempt }]
            : [],
        };
      }
      return { rows: state.latestAttempt ? [{ ...state.latestAttempt }] : [] };
    }

    if (text.includes("outcome = 'applied'")) {
      const rows = state.deliveries
        .filter(delivery => (
          String(delivery.repo_id) === String(params[0])
          && String(delivery.ticket_id) === String(params[1])
          && delivery.outcome === 'applied'
          && delivery.id !== params[2]
        ))
        .sort((a, b) => (
          new Date(b.event_at || b.received_at) - new Date(a.event_at || a.received_at)
        ));
      return { rows: rows.length ? [{ at: rows[0].event_at || rows[0].received_at }] : [] };
    }

    if (text.includes('SELECT * FROM git_webhook_deliveries')) {
      if (failDeliveryRead) throw new Error('delivery read failed');
      const row = state.deliveries.find(delivery => (
        String(delivery.repo_id) === String(params[0])
        && delivery.delivery_id === params[1]
      ));
      return { rows: row ? [{ ...row }] : [] };
    }

    if (text.includes('UPDATE git_webhook_deliveries')) {
      if (state.failAppliedUpdate && params[1] === 'applied') {
        throw new Error('delivery finish failed');
      }
      const row = state.deliveries.find(delivery => delivery.id === params[0]);
      if (!row) return { rows: [] };
      if (text.includes('processed_at = NULL')) {
        if (params[3] !== undefined && row.outcome !== params[3]) return { rows: [] };
        row.outcome = 'received';
        row.error_code = null;
        row.processed_at = null;
      } else {
        row.outcome = params[1];
        row.error_code = params[2];
        if (params[3] != null) row.ticket_id = params[3];
        if (params[4] != null) row.review_number = params[4];
        if (params[5] != null) row.event_at = params[5];
        row.processed_at = new Date();
      }
      return { rows: [{ ...row }] };
    }

    if (text.includes('FROM tickets')) {
      if (text.includes('FOR UPDATE')) {
        const ticket = state.tickets.find(item => (
          String(item.id) === String(params[0])
          && String(item.project_id) === String(params[1])
        ));
        return { rows: ticket ? [{ ...ticket }] : [] };
      }
      if (text.includes('pr_url IS NOT NULL')) {
        const key = params[1];
        const rows = state.tickets.filter(ticket => (
          ticket.pr_url && normalizeUrlKey(ticket.pr_url) === key
        ));
        return { rows: rows.map(ticket => ({ ...ticket })) };
      }
      if (text.includes('branch_name = $2')) {
        const rows = state.tickets.filter(ticket => (
          ticket.branch_name === params[1]
          && (!ticket.pr_url || String(ticket.pr_url).trim() === '')
        ));
        return { rows: rows.map(ticket => ({ ...ticket })) };
      }
    }

    if (text.includes('UPDATE tickets')) {
      if (state.failTicketUpdate) throw new Error('ticket update failed');
      const ticket = state.tickets.find(item => String(item.id) === String(params[1]));
      if (ticket) ticket.pr_state = params[0];
      return { rows: [] };
    }

    throw new Error(`unexpected SQL: ${text}`);
  }

  pool.query.mockImplementation(execute);
  pool.connect.mockResolvedValue({ query: execute, release: jest.fn() });
  return state;
}

describe('GitWebhookService binding (fg-63 B2b)', () => {
  let service;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NODE_ENV = 'test';
    process.env.GIT_WEBHOOKS_ENABLED = 'true';
    delete process.env.GIT_WEBHOOK_RECEIVED_STALE_SECONDS;
    service = new GitWebhookService();
    FixDispatchService.assertCanCreate.mockResolvedValue('manual');
    FixRequestService.createOrEnsureWithClient.mockResolvedValue({
      request: { id: 'fix-request-1' },
      created: true,
    });
    NotificationService.createForGitEvent.mockResolvedValue([{ id: 1 }]);
    MergeQueueService.reconcileStale.mockResolvedValue({ processed: 0 });
  });

  afterEach(() => {
    delete process.env.GIT_WEBHOOKS_ENABLED;
    delete process.env.GIT_WEBHOOK_RECEIVED_STALE_SECONDS;
  });

  it('applies only pr_state for a ticket matched by PR URL', async () => {
    const state = makeDb();
    const body = pullBody({ action: 'reopened' });

    const result = await service.receiveAndBind('1', 'github', headers(body), body);

    expect(result).toMatchObject({
      outcome: 'applied',
      ticketId: 42,
      state: 'open',
    });
    expect(state.tickets[0]).toMatchObject({
      pr_state: 'open',
      status: 'review',
      phase: 'review',
    });
    expect(state.deliveries[0]).toMatchObject({
      outcome: 'applied',
      ticket_id: 42,
    });
  });

  it('enqueues QA for an external PR head push without a new harness run', async () => {
    const state = makeDb();
    const body = pullBody({ action: 'synchronize' });

    const result = await service.receiveAndBind('1', 'github', headers(body), body);

    expect(result).toMatchObject({ outcome: 'applied', ticketId: 42, state: 'open' });
    expect(QaVerificationService.enqueueForTicket).toHaveBeenCalledWith(42, {
      headSha: HEAD,
      prUrl: 'https://github.com/acme/widgets/pull/42',
      headRef: 'feat/login',
    });
    expect(state.tickets[0].pr_state).toBe('open');
  });

  it('does not enqueue QA for closed or merged PR webhooks', async () => {
    const state = makeDb();
    const body = pullBody({ action: 'closed', merged: true });

    const result = await service.receiveAndBind('1', 'github', headers(body), body);

    expect(result).toMatchObject({ outcome: 'applied', ticketId: 42, state: 'merged' });
    expect(QaVerificationService.enqueueForTicket).not.toHaveBeenCalled();
    expect(state.tickets[0].pr_state).toBe('merged');
  });

  it('matches a ticket by branch only when the payload has no PR URL', async () => {
    const state = makeDb({
      tickets: [{ ...TICKET, pr_url: null }],
    });
    const body = pullBody({ url: null });

    const result = await service.receiveAndBind('1', 'github', headers(body), body);

    expect(result).toMatchObject({ outcome: 'applied', ticketId: 42 });
    expect(state.tickets[0].pr_state).toBe('open');
  });

  it('does not fall back to a branch when a payload URL mismatches', async () => {
    const state = makeDb({
      tickets: [{
        ...TICKET,
        pr_url: 'https://gitlab.example.com/group/app/-/merge_requests/7',
        pr_state: 'merged',
      }],
    });
    const body = pullBody({
      action: 'closed',
      url: 'https://github.com/acme/widgets/pull/99',
    });

    const result = await service.receiveAndBind('1', 'github', headers(body), body);

    expect(result).toMatchObject({
      outcome: 'ignored',
      reason: 'ticket_pr_mismatch',
    });
    expect(state.tickets[0].pr_state).toBe('merged');
  });

  it('does not branch-match a ticket that already has a PR URL', async () => {
    const state = makeDb();
    const body = pullBody({ url: null });

    const result = await service.receiveAndBind('1', 'github', headers(body), body);

    expect(result).toMatchObject({
      outcome: 'ignored',
      reason: 'ticket_not_found',
    });
    expect(state.tickets[0].pr_state).toBe('draft');
  });

  it('ignores a delivery for another repository', async () => {
    const state = makeDb();
    const body = pullBody({ repository: 'other/widgets' });

    const result = await service.receiveAndBind('1', 'github', headers(body), body);

    expect(result).toMatchObject({
      outcome: 'ignored',
      reason: 'repository_mismatch',
    });
    expect(state.tickets[0].pr_state).toBe('draft');
  });

  it('hands a changes-requested review to the fix loop with the review SHA', async () => {
    const state = makeDb();
    const body = reviewBody('changes_requested');

    const result = await service.receiveAndBind('1', 'github', headers(body, {
      event: 'pull_request_review',
    }), body);

    expect(result).toMatchObject({
      outcome: 'applied',
      state: 'changes_requested',
      ticketId: 42,
      fixRequestCreated: true,
      fixRequestId: 'fix-request-1',
    });
    expect(FixDispatchService.assertCanCreate).toHaveBeenCalledWith(
      42, 'human', { db: expect.anything() }
    );
    const [client, ticketId, input, options] = FixRequestService.createOrEnsureWithClient.mock.calls[0];
    expect(client).toBeTruthy();
    expect(ticketId).toBe(42);
    expect(input.feedback).toContain('review requested changes');
    expect(input.feedback).toContain('Please add input validation.');
    expect(input.feedback).toContain('https://github.com/acme/widgets/pull/42');
    expect(options.actorId).toBeNull();
    expect(options.branchResolution).toEqual({
      branch: 'feat/login',
      reviewedSha: 'b'.repeat(40),
      round: 0,
    });
    expect(NotificationService.createForGitEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 1,
        ticketId: 42,
        state: 'changes_requested',
        action: 'submitted',
        reason: null,
      }),
      { client: expect.anything() }
    );
    // The webhook does not write pr_state on the handoff path; the fix service
    // owns status/phase/review_state.
    expect(state.tickets[0].pr_state).toBe('draft');
  });

  it('redacts and bounds the review body in the fix feedback', async () => {
    makeDb();
    const secret = `ghp_${'a'.repeat(30)}`;
    const body = reviewBody('changes_requested', {
      body: `Please fix this.\n${secret}\n${'x'.repeat(5000)}`,
    });

    await service.receiveAndBind('1', 'github', headers(body, {
      event: 'pull_request_review',
    }), body);

    const input = FixRequestService.createOrEnsureWithClient.mock.calls[0][2];
    expect(input.feedback).not.toContain(secret);
    expect(input.feedback).toContain('[REDACTED]');
    expect(input.feedback.length).toBeLessThan(5000);
  });

  it('starts a fix for a newer review round on a new commit', async () => {
    const newSha = 'b'.repeat(40);
    makeDb({
      latestAttempt: {
        reviewed_sha: 'd'.repeat(40),
        round: 0,
        completed_at: '2026-12-01T10:00:00Z',
      },
    });
    const body = reviewBody('changes_requested', { commitId: newSha });

    const result = await service.receiveAndBind('1', 'github', headers(body, {
      event: 'pull_request_review',
    }), body);

    expect(result).toMatchObject({
      outcome: 'applied',
      state: 'changes_requested',
    });
    const options = FixRequestService.createOrEnsureWithClient.mock.calls[0][3];
    expect(options.branchResolution.reviewedSha).toBe(newSha);
    expect(options.trustedBranchResolution).toBe(true);
  });

  it('ignores a review older than the latest completed attempt', async () => {
    makeDb({
      latestAttempt: {
        reviewed_sha: 'd'.repeat(40),
        round: 1,
        completed_at: '2026-12-01T13:00:00Z',
      },
    });
    const body = reviewBody('changes_requested', { commitId: 'b'.repeat(40) });

    const result = await service.receiveAndBind('1', 'github', headers(body, {
      event: 'pull_request_review',
    }), body);

    expect(result).toMatchObject({
      outcome: 'ignored',
      reason: 'review_base_moved',
    });
    expect(FixRequestService.createOrEnsureWithClient).not.toHaveBeenCalled();
    expect(NotificationService.createForGitEvent).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'review_base_moved' }),
      { client: expect.anything() }
    );
  });

  it('ignores a review that is not on the current PR head', async () => {
    makeDb();
    const body = reviewBody('changes_requested', {
      commitId: 'b'.repeat(40),
      headSha: 'c'.repeat(40),
    });

    const result = await service.receiveAndBind('1', 'github', headers(body, {
      event: 'pull_request_review',
    }), body);

    expect(result).toMatchObject({
      outcome: 'ignored',
      reason: 'review_base_moved',
    });
    expect(FixRequestService.createOrEnsureWithClient).not.toHaveBeenCalled();
  });

  it('classifies an active-request conflict distinctly from a moved base', async () => {
    makeDb();
    FixRequestService.createOrEnsureWithClient.mockRejectedValue(
      new ConflictError('An active fix request already exists for this ticket')
    );
    const body = reviewBody('changes_requested');

    const result = await service.receiveAndBind('1', 'github', headers(body, {
      event: 'pull_request_review',
    }), body);

    expect(result).toMatchObject({
      outcome: 'ignored',
      reason: 'fix_request_exists',
    });
    expect(NotificationService.createForGitEvent).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'fix_request_exists' }),
      { client: expect.anything() }
    );
  });

  it('notifies and ignores a changes-requested handoff when the fix loop is off', async () => {
    const state = makeDb();
    FixDispatchService.assertCanCreate.mockRejectedValue(
      new ConflictError('Fix loop is disabled for this project')
    );
    const body = reviewBody('changes_requested');

    const result = await service.receiveAndBind('1', 'github', headers(body, {
      event: 'pull_request_review',
    }), body);

    expect(result).toMatchObject({
      outcome: 'ignored',
      reason: 'fix_loop_off',
      ticketId: 42,
    });
    expect(FixRequestService.createOrEnsureWithClient).not.toHaveBeenCalled();
    expect(NotificationService.createForGitEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ignored',
        reason: 'fix_loop_off',
      }),
      { client: expect.anything() }
    );
    expect(state.tickets[0].pr_state).toBe('draft');
  });

  it('falls back to the ticket review SHA when the provider omits the commit', async () => {
    const cached = 'c'.repeat(40);
    const state = makeDb({
      tickets: [{ ...TICKET, reviewed_sha: cached }],
    });
    const body = JSON.stringify({
      action: 'submitted',
      repository: { full_name: 'acme/widgets' },
      review: {
        state: 'changes_requested',
        commit_id: null,
        submitted_at: '2026-12-01T12:00:00Z',
      },
      pull_request: {
        number: 42,
        html_url: 'https://github.com/acme/widgets/pull/42',
        updated_at: '2026-12-01T12:00:00Z',
        head: { ref: 'feat/login', sha: HEAD },
        base: { ref: 'main' },
      },
    });

    const result = await service.receiveAndBind('1', 'github', headers(body, {
      event: 'pull_request_review',
    }), body);

    expect(result).toMatchObject({ outcome: 'applied', state: 'changes_requested' });
    const options = FixRequestService.createOrEnsureWithClient.mock.calls[0][3];
    expect(options.branchResolution.reviewedSha).toBe(cached);
    expect(state.tickets[0].pr_state).toBe('draft');
  });

  it('uses the latest completed attempt SHA and round for the handoff', async () => {
    const attemptSha = 'd'.repeat(40);
    makeDb({
      latestAttempt: { reviewed_sha: attemptSha, round: 2 },
    });
    const body = JSON.stringify({
      action: 'submitted',
      repository: { full_name: 'acme/widgets' },
      review: {
        state: 'changes_requested',
        commit_id: null,
        submitted_at: '2026-12-01T12:00:00Z',
      },
      pull_request: {
        number: 42,
        html_url: 'https://github.com/acme/widgets/pull/42',
        updated_at: '2026-12-01T12:00:00Z',
        head: { ref: 'feat/login', sha: HEAD },
        base: { ref: 'main' },
      },
    });

    await service.receiveAndBind('1', 'github', headers(body, {
      event: 'pull_request_review',
    }), body);

    const options = FixRequestService.createOrEnsureWithClient.mock.calls[0][3];
    expect(options.branchResolution).toEqual({
      branch: 'feat/login',
      reviewedSha: attemptSha,
      round: 2,
    });
  });

  it('uses the ticket review round when no attempt matches the new review', async () => {
    makeDb({
      tickets: [{ ...TICKET, review_round: 2 }],
    });
    const body = reviewBody('changes_requested', { commitId: 'b'.repeat(40) });

    const result = await service.receiveAndBind('1', 'github', headers(body, {
      event: 'pull_request_review',
    }), body);

    expect(result).toMatchObject({ outcome: 'applied', state: 'changes_requested' });
    const options = FixRequestService.createOrEnsureWithClient.mock.calls[0][3];
    expect(options.branchResolution.round).toBe(2);
    expect(options.trustedBranchResolution).toBe(true);
  });

  it('keeps the current review when its attempt completed after the event time', async () => {
    makeDb({
      latestAttempt: {
        reviewed_sha: 'b'.repeat(40),
        round: 1,
        completed_at: '2026-12-01T12:05:00Z',
      },
    });
    const body = reviewBody('changes_requested', { commitId: 'b'.repeat(40) });

    const result = await service.receiveAndBind('1', 'github', headers(body, {
      event: 'pull_request_review',
    }), body);

    expect(result).toMatchObject({ outcome: 'applied', state: 'changes_requested' });
    const options = FixRequestService.createOrEnsureWithClient.mock.calls[0][3];
    expect(options.branchResolution.round).toBe(1);
  });

  it('ignores a changes-requested review without a review commit', async () => {
    const state = makeDb({
      tickets: [{ ...TICKET, reviewed_sha: null, branch_name: null }],
    });
    const body = JSON.stringify({
      action: 'submitted',
      repository: { full_name: 'acme/widgets' },
      review: {
        state: 'changes_requested',
        commit_id: null,
        submitted_at: '2026-12-01T12:00:00Z',
      },
      pull_request: {
        number: 42,
        html_url: 'https://github.com/acme/widgets/pull/42',
        updated_at: '2026-12-01T12:00:00Z',
        head: { ref: null, sha: HEAD },
        base: { ref: 'main' },
      },
    });

    const result = await service.receiveAndBind('1', 'github', headers(body, {
      event: 'pull_request_review',
    }), body);

    expect(result).toMatchObject({
      outcome: 'ignored',
      reason: 'missing_review_head',
    });
    expect(FixRequestService.createOrEnsureWithClient).not.toHaveBeenCalled();
    expect(NotificationService.createForGitEvent).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'missing_review_head' }),
      { client: expect.anything() }
    );
    expect(state.tickets[0].pr_state).toBe('draft');
  });

  it('ignores a changes-requested review when the ticket is no longer in review', async () => {
    const state = makeDb({
      tickets: [{ ...TICKET, status: 'in_progress', phase: 'in_progress' }],
    });
    const body = reviewBody('changes_requested');

    const result = await service.receiveAndBind('1', 'github', headers(body, {
      event: 'pull_request_review',
    }), body);

    expect(result).toMatchObject({
      outcome: 'ignored',
      reason: 'ticket_not_in_review',
      ticketId: 42,
    });
    expect(FixRequestService.createOrEnsureWithClient).not.toHaveBeenCalled();
    expect(NotificationService.createForGitEvent).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'ticket_not_in_review' }),
      { client: expect.anything() }
    );
    expect(state.tickets[0].pr_state).toBe('draft');
  });

  it('ignores and notifies when the review base moved', async () => {
    const state = makeDb();
    FixRequestService.createOrEnsureWithClient.mockRejectedValue(
      new ConflictError('The review base changed while creating the fix request; retry')
    );
    const body = reviewBody('changes_requested');

    const result = await service.receiveAndBind('1', 'github', headers(body, {
      event: 'pull_request_review',
    }), body);

    expect(result).toMatchObject({
      outcome: 'ignored',
      reason: 'review_base_moved',
      ticketId: 42,
    });
    expect(NotificationService.createForGitEvent).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'review_base_moved' }),
      { client: expect.anything() }
    );
    expect(state.tickets[0].pr_state).toBe('draft');
  });

  it('rolls back and marks the delivery failed when a handoff notification fails', async () => {
    const state = makeDb();
    NotificationService.createForGitEvent.mockRejectedValue(
      new Error('notification insert failed')
    );
    const body = reviewBody('changes_requested');

    await expect(service.receiveAndBind('1', 'github', headers(body, {
      event: 'pull_request_review',
    }), body)).rejects.toMatchObject({
      statusCode: 500,
      code: 'WEBHOOK_FAILED',
    });
    expect(state.deliveries[0].outcome).toBe('failed');
    expect(state.tickets[0].pr_state).toBe('draft');
  });

  it('keeps approved and commented reviews audit-only without a notification', async () => {
    const state = makeDb();
    const body = reviewBody('approved');

    const result = await service.receiveAndBind('1', 'github', headers(body, {
      event: 'pull_request_review',
    }), body);

    expect(result).toMatchObject({
      outcome: 'ignored',
      reason: 'review_audit_only',
    });
    expect(FixRequestService.createOrEnsureWithClient).not.toHaveBeenCalled();
    expect(NotificationService.createForGitEvent).not.toHaveBeenCalled();
    expect(state.tickets[0].pr_state).toBe('draft');
  });

  it('notifies the project audience when a merge is applied', async () => {
    const state = makeDb();
    const body = pullBody({
      action: 'closed',
      merged: true,
      updated: '2026-12-01T13:00:00Z',
    });

    const result = await service.receiveAndBind('1', 'github', headers(body), body);

    expect(result).toMatchObject({ outcome: 'applied', state: 'merged' });
    expect(NotificationService.createForGitEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 1,
        ticketId: 42,
        provider: 'github',
        state: 'merged',
        reason: null,
      }),
      { client: expect.anything() }
    );
    expect(state.tickets[0].pr_state).toBe('merged');
  });

  it('FR1: reconciles the merge queue after an applied merge', async () => {
    makeDb();
    const body = pullBody({
      action: 'closed',
      merged: true,
      updated: '2026-12-01T13:00:00Z',
    });

    const result = await service.receiveAndBind('1', 'github', headers(body), body);

    expect(result).toMatchObject({ outcome: 'applied', state: 'merged' });
    expect(MergeQueueService.reconcileStale).toHaveBeenCalledWith({
      projectId: 1,
      limit: 5,
    });
  });

  it('FR2: does not reconcile for a non-merge event', async () => {
    makeDb();
    const body = pullBody({ action: 'opened', updated: '2026-12-01T12:00:00Z' });

    const result = await service.receiveAndBind('1', 'github', headers(body), body);

    expect(result).toMatchObject({ outcome: 'applied', state: 'open' });
    expect(MergeQueueService.reconcileStale).not.toHaveBeenCalled();
  });

  it('NFR1: a reconcile failure does not fail the applied delivery', async () => {
    const state = makeDb();
    MergeQueueService.reconcileStale.mockRejectedValue(
      new Error('reconcile unavailable')
    );
    const body = pullBody({
      action: 'closed',
      merged: true,
      updated: '2026-12-01T13:00:00Z',
    });

    const result = await service.receiveAndBind('1', 'github', headers(body), body);
    await new Promise(resolve => setImmediate(resolve));

    expect(result).toMatchObject({ outcome: 'applied', state: 'merged' });
    expect(state.deliveries[0].outcome).toBe('applied');
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('failed for project 1: reconcile unavailable')
    );
  });

  it('NFR1: a synchronous reconcile throw does not fail the applied delivery', async () => {
    const state = makeDb();
    MergeQueueService.reconcileStale.mockImplementation(() => {
      throw new Error('reconcile bootstrap failed');
    });
    const body = pullBody({
      action: 'closed',
      merged: true,
      updated: '2026-12-01T13:00:00Z',
    });

    const result = await service.receiveAndBind('1', 'github', headers(body), body);

    expect(result).toMatchObject({ outcome: 'applied', state: 'merged' });
    expect(state.deliveries[0].outcome).toBe('applied');
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('failed for project 1: reconcile bootstrap failed')
    );
  });

  it('marks a merge delivery failed when its notification fails', async () => {
    const state = makeDb();
    NotificationService.createForGitEvent.mockRejectedValue(
      new Error('notification insert failed')
    );
    const body = pullBody({
      action: 'closed',
      merged: true,
      updated: '2026-12-01T13:00:00Z',
    });

    await expect(service.receiveAndBind('1', 'github', headers(body), body))
      .rejects.toMatchObject({ statusCode: 500, code: 'WEBHOOK_FAILED' });
    expect(state.deliveries[0].outcome).toBe('failed');
    expect(state.deliveries[0].error_code).toBe('processing_error');
  });

  it('ignores an older event when a newer delivery was already applied', async () => {
    const state = makeDb({
      deliveries: [{
        id: 1,
        repo_id: 7,
        project_id: 1,
        provider: 'github',
        delivery_id: 'newer',
        event: 'pull_request',
        action: 'closed',
        outcome: 'applied',
        ticket_id: 42,
        review_number: 42,
        event_at: new Date('2026-12-01T13:00:00Z'),
        received_at: new Date('2026-12-01T13:00:01Z'),
        payload_sha256: 'c'.repeat(64),
      }],
      tickets: [{ ...TICKET, pr_state: 'merged' }],
    });
    const body = pullBody({ action: 'reopened', updated: '2026-12-01T12:00:00Z' });

    const result = await service.receiveAndBind('1', 'github', headers(body), body);

    expect(result).toMatchObject({
      outcome: 'ignored',
      reason: 'stale_event',
    });
    expect(state.tickets[0].pr_state).toBe('merged');
  });

  it('rolls back and marks a failed delivery so a retry can apply it', async () => {
    const state = makeDb();
    state.failTicketUpdate = true;
    const body = pullBody({ action: 'reopened' });

    await expect(service.receiveAndBind('1', 'github', headers(body), body))
      .rejects.toMatchObject({ statusCode: 500, code: 'WEBHOOK_FAILED' });
    expect(state.tickets[0].pr_state).toBe('draft');
    expect(state.deliveries[0]).toMatchObject({
      outcome: 'failed',
      error_code: 'processing_error',
    });

    state.failTicketUpdate = false;
    const retried = await service.receiveAndBind('1', 'github', headers(body), body);

    expect(retried).toMatchObject({ outcome: 'applied', duplicate: false });
    expect(state.tickets[0].pr_state).toBe('open');
    expect(state.deliveries[0]).toMatchObject({
      outcome: 'applied',
      error_code: null,
    });
  });

  it('retries an abandoned received delivery after the stale threshold', async () => {
    const state = makeDb({
      deliveries: [{
        id: 9,
        repo_id: 7,
        project_id: 1,
        provider: 'github',
        delivery_id: 'delivery-1',
        event: 'pull_request',
        action: 'opened',
        outcome: 'received',
        ticket_id: null,
        review_number: 42,
        event_at: null,
        received_at: new Date(Date.now() - 10 * 60 * 1000),
        payload_sha256: 'd'.repeat(64),
      }],
    });
    const body = pullBody({ action: 'reopened' });

    const result = await service.receiveAndBind('1', 'github', headers(body), body);

    expect(result).toMatchObject({ outcome: 'applied', duplicate: false });
    expect(state.tickets[0].pr_state).toBe('open');
  });

  it('keeps a fresh in-flight received delivery as a duplicate', async () => {
    const state = makeDb({
      deliveries: [{
        id: 9,
        repo_id: 7,
        project_id: 1,
        provider: 'github',
        delivery_id: 'delivery-1',
        event: 'pull_request',
        action: 'opened',
        outcome: 'received',
        ticket_id: null,
        review_number: 42,
        event_at: null,
        received_at: new Date(),
        payload_sha256: 'd'.repeat(64),
      }],
    });
    const body = pullBody({ action: 'reopened' });

    const result = await service.receiveAndBind('1', 'github', headers(body), body);

    expect(result).toMatchObject({ outcome: 'received', duplicate: true });
    expect(state.tickets[0].pr_state).toBe('draft');
  });

  it('applies the GitLab service path with its delivery id and event name', async () => {
    const gitlabRepo = {
      ...REPO,
      provider: 'gitlab',
      repo_url: 'https://gitlab.example.com/acme/widgets.git',
      provider_base_url: 'https://gitlab.example.com',
    };
    const state = makeDb({
      repo: gitlabRepo,
      tickets: [{ ...TICKET, pr_url: GITLAB_URL }],
    });
    const body = gitlabBody({ action: 'open' });

    const result = await service.receiveAndBind('1', 'gitlab', gitlabHeaders(body), body);

    expect(result).toMatchObject({
      provider: 'gitlab',
      event: 'merge_request',
      action: 'open',
      outcome: 'applied',
      deliveryId: 'gitlab-1',
      ticketId: 42,
    });
    expect(state.tickets[0].pr_state).toBe('open');
    expect(state.deliveries[0]).toMatchObject({ provider: 'gitlab', outcome: 'applied' });
  });

  it('wraps a second delivery read failure as 500', async () => {
    const state = makeDb({
      deliveries: [{
        id: 9,
        repo_id: 7,
        project_id: 1,
        provider: 'github',
        delivery_id: 'delivery-1',
        event: 'pull_request',
        action: 'opened',
        outcome: 'failed',
        ticket_id: null,
        review_number: 42,
        event_at: null,
        received_at: new Date(),
        payload_sha256: 'd'.repeat(64),
      }],
      failDeliveryRead: true,
    });
    const body = pullBody({ action: 'reopened' });

    await expect(service.receiveAndBind('1', 'github', headers(body), body))
      .rejects.toMatchObject({
        statusCode: 500,
        code: 'WEBHOOK_FAILED',
        message: 'Webhook delivery could not be read',
      });
    expect(state.tickets[0].pr_state).toBe('draft');
  });

  it('rolls back the ticket and marks the delivery failed when the finish write fails', async () => {
    const state = makeDb();
    state.failAppliedUpdate = true;
    const body = pullBody({ action: 'reopened' });

    await expect(service.receiveAndBind('1', 'github', headers(body), body))
      .rejects.toMatchObject({ statusCode: 500, code: 'WEBHOOK_FAILED' });
    expect(state.tickets[0].pr_state).toBe('draft');
    expect(state.deliveries[0]).toMatchObject({
      outcome: 'failed',
      error_code: 'processing_error',
    });

    state.failAppliedUpdate = false;
    const retried = await service.receiveAndBind('1', 'github', headers(body), body);

    expect(retried).toMatchObject({ outcome: 'applied', duplicate: false });
    expect(state.tickets[0].pr_state).toBe('open');
  });
});
