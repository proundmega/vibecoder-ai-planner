jest.mock('../db', () => ({
  pool: { query: jest.fn().mockResolvedValue({ rows: [] }) },
}));
jest.mock('../services/ProjectService', () => ({
  update: jest.fn(),
}));

const ProjectService = require('../services/ProjectService');
const { updateProject } = require('../controllers/projectController');

describe('updateProject smoke setting (fg-115)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('passes the command and timeout through to the service', async () => {
    ProjectService.update.mockResolvedValue({ id: 1 });
    const req = {
      params: { id: '1' },
      user: { userId: 7 },
      body: {
        name: 'Project',
        postMergeVerify: true,
        postMergeSmokeCommand: 'npm run smoke',
        postMergeSmokeTimeoutSeconds: 1200,
      },
    };
    const res = { json: jest.fn() };
    const next = jest.fn();

    await updateProject(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(ProjectService.update).toHaveBeenCalledWith(
      '1',
      expect.objectContaining({
        postMergeSmokeCommand: 'npm run smoke',
        postMergeSmokeTimeoutSeconds: 1200,
      }),
      7
    );
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { id: 1 },
    });
  });

  it('forwards a blank command so the service can clear it', async () => {
    ProjectService.update.mockResolvedValue({ id: 1 });
    const req = {
      params: { id: '1' },
      user: { userId: 7 },
      body: { name: 'Project', postMergeSmokeCommand: '' },
    };
    const res = { json: jest.fn() };

    await updateProject(req, res, jest.fn());

    expect(ProjectService.update).toHaveBeenCalledWith(
      '1',
      expect.objectContaining({ postMergeSmokeCommand: '' }),
      7
    );
  });
});
