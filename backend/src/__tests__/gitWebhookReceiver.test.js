const request = require('supertest');

jest.mock('../services/GitWebhookService', () => ({
  receiveAndBind: jest.fn(),
}));
jest.mock('../utils/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));

const app = require('../index');
const GitWebhookService = require('../services/GitWebhookService');
const { AppError, UnauthorizedError } = require('../errors/HttpError');

function post(body = { action: 'opened' }) {
  return request(app)
    .post('/api/v1/git/webhooks/1/github')
    .set('X-GitHub-Event', 'pull_request')
    .set('X-GitHub-Delivery', 'delivery-1')
    .set('X-Hub-Signature-256', 'sha256=abc')
    .send(body);
}

describe('fg-63 B2b webhook receiver route', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    GitWebhookService.receiveAndBind.mockResolvedValue({
      provider: 'github',
      event: 'pull_request',
      action: 'opened',
      outcome: 'applied',
      duplicate: false,
      deliveryId: 'delivery-1',
      reviewNumber: 42,
      ticketId: 42,
      state: 'open',
    });
  });

  it('passes the raw body and path parameters to the binding service', async () => {
    const res = await post();

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({
      outcome: 'applied',
      ticketId: 42,
      state: 'open',
    });
    const [projectId, provider, headers, rawBody] = GitWebhookService.receiveAndBind.mock.calls[0];
    expect(projectId).toBe('1');
    expect(provider).toBe('github');
    expect(headers['x-github-event']).toBe('pull_request');
    expect(Buffer.isBuffer(rawBody)).toBe(true);
  });

  it('returns 200 for ignored and duplicate outcomes', async () => {
    GitWebhookService.receiveAndBind.mockResolvedValue({
      outcome: 'ignored',
      duplicate: false,
      reason: 'repository_mismatch',
    });

    const res = await post();

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({
      outcome: 'ignored',
      reason: 'repository_mismatch',
    });
  });

  it('returns 400 for invalid JSON recorded by the service', async () => {
    GitWebhookService.receiveAndBind.mockRejectedValue(
      new AppError('Invalid webhook payload', 400, 'INVALID_JSON')
    );

    const res = await post();

    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('surfaces an invalid signature as 401', async () => {
    const error = new UnauthorizedError('Invalid webhook signature');
    error.code = 'WEBHOOK_UNAUTHORIZED';
    GitWebhookService.receiveAndBind.mockRejectedValue(error);

    const res = await post();

    expect(res.statusCode).toBe(401);
    expect(res.body.error.code).toBe('WEBHOOK_UNAUTHORIZED');
  });

  it('surfaces a processing failure as 500', async () => {
    GitWebhookService.receiveAndBind.mockRejectedValue(
      new AppError('Webhook delivery could not be applied', 500, 'WEBHOOK_FAILED')
    );

    const res = await post();

    expect(res.statusCode).toBe(500);
    expect(res.body.error.code).toBe('WEBHOOK_FAILED');
  });

  it('rejects an oversized body before the service', async () => {
    const res = await request(app)
      .post('/api/v1/git/webhooks/1/github')
      .set('X-GitHub-Event', 'pull_request')
      .send({ payload: 'x'.repeat(1024 * 1024 + 10) });

    expect(res.statusCode).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(GitWebhookService.receiveAndBind).not.toHaveBeenCalled();
  });

  it('rejects a malformed project id', async () => {
    const res = await request(app)
      .post('/api/v1/git/webhooks/not-a-number/github')
      .send({});

    expect(res.statusCode).toBe(400);
    expect(GitWebhookService.receiveAndBind).not.toHaveBeenCalled();
  });
});
