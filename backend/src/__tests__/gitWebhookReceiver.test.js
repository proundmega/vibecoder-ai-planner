const request = require('supertest');

jest.mock('../services/GitWebhookDeliveryService', () => ({
  receive: jest.fn(),
}));
jest.mock('../utils/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));

const app = require('../index');
const GitWebhookDeliveryService = require('../services/GitWebhookDeliveryService');
const { UnauthorizedError } = require('../errors/HttpError');

function post(body = { action: 'opened' }) {
  return request(app)
    .post('/api/v1/git/webhooks/1/github')
    .set('X-GitHub-Event', 'pull_request')
    .set('X-GitHub-Delivery', 'delivery-1')
    .set('X-Hub-Signature-256', 'sha256=abc')
    .send(body);
}

describe('fg-63 B2 webhook receiver route', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    GitWebhookDeliveryService.receive.mockResolvedValue({
      httpStatus: 200,
      outcome: 'applied',
      ticketId: 42,
      reviewNumber: 42,
      errorCode: null,
    });
  });

  it('passes the raw body to the delivery service', async () => {
    const res = await post();

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({ outcome: 'applied', ticketId: 42 });
    const input = GitWebhookDeliveryService.receive.mock.calls[0][0];
    expect(input.projectId).toBe('1');
    expect(input.provider).toBe('github');
    expect(Buffer.isBuffer(input.rawBody)).toBe(true);
    expect(input.headers['x-github-event']).toBe('pull_request');
  });

  it('returns 200 for ignored and duplicate outcomes', async () => {
    GitWebhookDeliveryService.receive.mockResolvedValue({
      httpStatus: 200,
      outcome: 'ignored',
      errorCode: 'repository_mismatch',
    });

    const res = await post();

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({
      outcome: 'ignored',
      errorCode: 'repository_mismatch',
    });
  });

  it('returns 400 for invalid JSON recorded by the service', async () => {
    GitWebhookDeliveryService.receive.mockResolvedValue({
      httpStatus: 400,
      outcome: 'failed',
      errorCode: 'invalid_json',
    });

    const res = await post();

    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('INVALID_PAYLOAD');
  });

  it('surfaces an invalid signature as 401', async () => {
    const error = new UnauthorizedError('Invalid webhook signature');
    error.code = 'INVALID_SIGNATURE';
    GitWebhookDeliveryService.receive.mockRejectedValue(error);

    const res = await post();

    expect(res.statusCode).toBe(401);
    expect(res.body.error.code).toBe('INVALID_SIGNATURE');
  });

  it('rejects an oversized body before the service', async () => {
    const res = await request(app)
      .post('/api/v1/git/webhooks/1/github')
      .set('X-GitHub-Event', 'pull_request')
      .send({ payload: 'x'.repeat(1024 * 1024 + 10) });

    expect(res.statusCode).toBe(413);
    expect(GitWebhookDeliveryService.receive).not.toHaveBeenCalled();
  });

  it('rejects a malformed project id', async () => {
    const res = await request(app)
      .post('/api/v1/git/webhooks/not-a-number/github')
      .send({});

    expect(res.statusCode).toBe(400);
    expect(GitWebhookDeliveryService.receive).not.toHaveBeenCalled();
  });
});
