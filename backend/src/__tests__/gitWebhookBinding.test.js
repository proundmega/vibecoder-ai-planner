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

const { pool } = require('../db');
const {
  GitWebhookService,
  normalizeUrlKey,
} = require('../services/GitWebhookService');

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

function reviewBody(decision = 'changes_requested') {
  return JSON.stringify({
    action: 'submitted',
    repository: { full_name: 'acme/widgets' },
    review: {
      state: decision,
      commit_id: 'b'.repeat(40),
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
  failDeliveryRead = false,
} = {}) {
  const state = {
    repo,
    tickets: tickets.map(ticket => ({ ...ticket })),
    deliveries: deliveries.map(delivery => ({ ...delivery })),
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

  it('records a changes-requested review as an audit-only pending handoff', async () => {
    const state = makeDb();
    const body = reviewBody('changes_requested');

    const result = await service.receiveAndBind('1', 'github', headers(body, {
      event: 'pull_request_review',
    }), body);

    expect(result).toMatchObject({
      outcome: 'ignored',
      reason: 'fix_handoff_pending',
      ticketId: 42,
    });
    expect(state.tickets[0].pr_state).toBe('draft');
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
