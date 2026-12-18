const { pool } = require('../db');
const Project = require('../models/project');
const ProjectService = require('../services/ProjectService');
const { updateProjectSchema } = require('../validators/projects');
const { updateProject } = require('../controllers/projectController');

jest.mock('../db', () => ({
  pool: { query: jest.fn(), transaction: jest.fn() },
  transaction: jest.fn(),
}));

describe('project review policy (fg-151 FR1)', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('validates review policy fields and rejects unknown modes', () => {
    const valid = updateProjectSchema.validate({
      name: 'P',
      reviewGateMode: 'warn',
      reviewRequireDistinctSession: false,
      reviewRequireDistinctModel: true,
      reviewRequireAgentReviewer: false,
    });
    expect(valid.error).toBeUndefined();
    expect(valid.value).toMatchObject({
      reviewGateMode: 'warn',
      reviewRequireDistinctSession: false,
      reviewRequireDistinctModel: true,
      reviewRequireAgentReviewer: false,
    });
    expect(updateProjectSchema.validate({ name: 'P', reviewGateMode: 'strict' }).error)
      .toBeDefined();
  });

  it('maps review policy columns with strict defaults for old rows', () => {
    expect(Project.fromRow({
      id: 1,
      name: 'P',
      review_gate_mode: 'off',
      review_require_distinct_session: false,
      review_require_distinct_model: true,
      review_require_agent_reviewer: false,
    })).toMatchObject({
      reviewGateMode: 'off',
      reviewRequireDistinctSession: false,
      reviewRequireDistinctModel: true,
      reviewRequireAgentReviewer: false,
    });
    expect(Project.fromRow({ id: 2, name: 'Old' })).toMatchObject({
      reviewGateMode: 'enforce',
      reviewRequireDistinctSession: true,
      reviewRequireDistinctModel: false,
      reviewRequireAgentReviewer: true,
    });
  });

  it('persists the complete policy atomically when a review field changes', async () => {
    pool.query.mockResolvedValue({
      rows: [{
        id: 1,
        name: 'P',
        description: '',
        owner_id: 5,
        review_gate_mode: 'warn',
        review_require_distinct_session: false,
        review_require_distinct_model: true,
        review_require_agent_reviewer: false,
      }],
    });

    const updated = await Project.update(1, 'P', '', null, {
      mergeMethod: 'squash',
      mergeRequireChecks: true,
      mergeChecksRequired: [],
      reviewGateMode: 'warn',
      reviewRequireDistinctSession: false,
      reviewRequireDistinctModel: true,
      reviewRequireAgentReviewer: false,
    });

    const [query, params] = pool.query.mock.calls[0];
    expect(query).toContain('review_gate_mode = $13');
    expect(query).toContain('review_require_distinct_session = $14');
    expect(query).toContain('review_require_distinct_model = $15');
    expect(query).toContain('review_require_agent_reviewer = $16');
    expect(params.slice(12, 16)).toEqual(['warn', false, true, false]);
    expect(updated).toMatchObject({
      reviewGateMode: 'warn',
      reviewRequireDistinctSession: false,
      reviewRequireDistinctModel: true,
      reviewRequireAgentReviewer: false,
    });
  });

  it('merges omitted policy fields from the current project and triggers atomic update', async () => {
    const current = Project.fromRow({
      id: 1,
      name: 'P',
      owner_id: 5,
      merge_method: 'squash',
      merge_require_checks: true,
      merge_checks_required: [],
      review_gate_mode: 'warn',
      review_require_distinct_session: true,
      review_require_distinct_model: false,
      review_require_agent_reviewer: true,
    });
    jest.spyOn(Project, 'findById').mockResolvedValue(current);
    const updateSpy = jest.spyOn(Project, 'update').mockResolvedValue({ id: 1 });

    await ProjectService.update(1, {
      name: 'P',
      reviewGateMode: 'off',
      reviewRequireDistinctModel: true,
    }, 5);

    expect(updateSpy).toHaveBeenCalledWith(1, 'P', undefined, null,
      expect.objectContaining({
        reviewGateMode: 'off',
        reviewRequireDistinctSession: true,
        reviewRequireDistinctModel: true,
        reviewRequireAgentReviewer: true,
      }));
  });

  it('forwards policy fields from the controller to the service', async () => {
    const updateSpy = jest.spyOn(ProjectService, 'update').mockResolvedValue({ id: 1 });
    const res = { json: jest.fn() };

    await updateProject({
      params: { id: '1' },
      user: { userId: 7 },
      body: {
        name: 'P',
        reviewGateMode: 'warn',
        reviewRequireDistinctSession: false,
        reviewRequireDistinctModel: true,
        reviewRequireAgentReviewer: false,
      },
    }, res, jest.fn());

    expect(updateSpy).toHaveBeenCalledWith('1', expect.objectContaining({
      reviewGateMode: 'warn',
      reviewRequireDistinctSession: false,
      reviewRequireDistinctModel: true,
      reviewRequireAgentReviewer: false,
    }), 7);
  });
});
