jest.mock('../services/RequirementTraceService', () => ({
  getLatest: jest.fn(),
  listEvents: jest.fn(),
  recompute: jest.fn(),
  waive: jest.fn(),
  revokeWaiver: jest.fn(),
}));

const RequirementTraceService = require('../services/RequirementTraceService');
const TraceabilityController = require('../controllers/traceabilityController');

function response() {
  return { json: jest.fn() };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('traceability controller', () => {
  test('get returns the latest report', async () => {
    RequirementTraceService.getLatest.mockResolvedValue({ ticketId: '1', counts: {} });
    const res = response();

    await TraceabilityController.get({ params: { ticketId: '1' } }, res);

    expect(RequirementTraceService.getLatest).toHaveBeenCalledWith('1');
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { ticketId: '1', counts: {} } });
  });

  test('events passes the runId filter', async () => {
    RequirementTraceService.listEvents.mockResolvedValue([]);
    const res = response();

    await TraceabilityController.events({ params: { ticketId: '1' }, query: { runId: 'run-1' } }, res);

    expect(RequirementTraceService.listEvents).toHaveBeenCalledWith('1', { runId: 'run-1' });
  });

  test('recompute passes the actor and prefers the body runId over the header', async () => {
    RequirementTraceService.recompute.mockResolvedValue({ ticketId: '1' });
    const res = response();
    const req = {
      params: { ticketId: '1' },
      body: { sha: 'abc', runId: 'body-run' },
      user: { userId: 7, role: 'project_admin' },
      get: jest.fn(() => 'header-run'),
    };

    await TraceabilityController.recompute(req, res);

    expect(RequirementTraceService.recompute).toHaveBeenCalledWith(
      '1',
      { sha: 'abc', runId: 'body-run' },
      { type: 'user', userId: 7, role: 'project_admin' },
      'body-run'
    );
  });

  test('an agent actor is recorded without a user id', async () => {
    RequirementTraceService.recompute.mockResolvedValue({ ticketId: '1' });
    const req = {
      params: { ticketId: '1' },
      body: { sha: 'abc' },
      agent: { id: 3 },
      get: jest.fn(() => 'header-run'),
    };

    await TraceabilityController.recompute(req, response());

    expect(RequirementTraceService.recompute).toHaveBeenCalledWith(
      '1',
      { sha: 'abc' },
      { type: 'agent', userId: null, agentId: 3 },
      'header-run'
    );
  });
});

describe('traceability waiver controller', () => {
  test('waive passes ids, reason, expiry and the user actor', async () => {
    RequirementTraceService.waive.mockResolvedValue({ ticketId: '1' });
    const res = { json: jest.fn() };
    const req = {
      params: { ticketId: '1' },
      body: { requirementIds: ['FR1', 'NFR2'], reason: 'tracked in fg-99', expiresAt: '2027-01-01' },
      user: { userId: 7, role: 'project_admin' },
    };

    await TraceabilityController.waive(req, res);

    expect(RequirementTraceService.waive).toHaveBeenCalledWith(
      '1',
      ['FR1', 'NFR2'],
      { reason: 'tracked in fg-99', expiresAt: '2027-01-01' },
      { type: 'user', userId: 7, role: 'project_admin' }
    );
  });

  test('revokeWaiver passes the requirement id', async () => {
    RequirementTraceService.revokeWaiver.mockResolvedValue({ ticketId: '1' });
    const res = { json: jest.fn() };

    await TraceabilityController.revokeWaiver({
      params: { ticketId: '1', requirementId: 'FR1' },
      user: { userId: 7, role: 'project_admin' },
    }, res);

    expect(RequirementTraceService.revokeWaiver).toHaveBeenCalledWith(
      '1',
      'FR1',
      { type: 'user', userId: 7, role: 'project_admin' }
    );
  });
});
