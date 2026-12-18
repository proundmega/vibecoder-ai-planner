const { pool } = require('../db');
const Project = require('../models/project');

jest.mock('../db', () => {
  const mockPool = {
    query: jest.fn(),
    transaction: jest.fn(),
  };
  return {
    pool: mockPool,
    connect: jest.fn(),
    transaction: mockPool.transaction,
  };
});

describe('Project Model - JOIN Behavior', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('findById', () => {
    it('should return project with owner_name when user exists (INNER JOIN match)', async () => {
      pool.query.mockResolvedValue({
        rows: [{
          id: 1,
          name: 'Test Project',
          description: 'Test desc',
          owner_id: 100,
          owner_name: 'Owner User',
          created_at: new Date(),
        }],
      });

      const result = await Project.findById(1);

      expect(result).toBeInstanceOf(Project);
      expect(result.id).toBe(1);
      expect(result.name).toBe('Test Project');
      expect(result.ownerId).toBe(100);
      expect(result.ownerName).toBe('Owner User');
      expect(pool.query).toHaveBeenCalledWith(
        expect.stringContaining('LEFT JOIN users'),
        [1]
      );
    });

    it('should return project when owner user is deleted or missing (LEFT JOIN null)', async () => {
      pool.query.mockResolvedValue({
        rows: [{
          id: 2,
          name: 'Orphan Project',
          description: 'Owner was deleted',
          owner_id: 999,
          owner_name: null,
          created_at: new Date(),
        }],
      });

      const result = await Project.findById(2);

      expect(result).toBeInstanceOf(Project);
      expect(result.id).toBe(2);
      expect(result.name).toBe('Orphan Project');
      expect(result.ownerId).toBe(999);
      expect(result.ownerName).toBeNull();
    });

    it('should return project when owner_id is NULL (LEFT JOIN null)', async () => {
      pool.query.mockResolvedValue({
        rows: [{
          id: 3,
          name: 'No Owner Project',
          description: 'No owner assigned',
          owner_id: null,
          owner_name: null,
          created_at: new Date(),
        }],
      });

      const result = await Project.findById(3);

      expect(result).toBeInstanceOf(Project);
      expect(result.id).toBe(3);
      expect(result.ownerId).toBeNull();
      expect(result.ownerName).toBeNull();
    });

    it('should return null when project does not exist', async () => {
      pool.query.mockResolvedValue({ rows: [] });

      const result = await Project.findById(999);

      expect(result).toBeNull();
    });

    it('should return null for soft-deleted projects', async () => {
      pool.query.mockResolvedValue({ rows: [] });

      const result = await Project.findById(1);

      expect(result).toBeNull();
      expect(pool.query).toHaveBeenCalledWith(
        expect.stringContaining('AND p.deleted_at IS NULL'),
        [1]
      );
    });
  });

  describe('findAll', () => {
    it('should return projects with owner_name when users exist', async () => {
      pool.query.mockResolvedValue({
        rows: [
          {
            id: 1,
            name: 'Project 1',
            description: 'Desc 1',
            owner_id: 100,
            owner_name: 'Owner 1',
            created_at: new Date(),
          },
          {
            id: 2,
            name: 'Project 2',
            description: 'Desc 2',
            owner_id: 200,
            owner_name: 'Owner 2',
            created_at: new Date(),
          },
        ],
      });

      const results = await Project.findAll(100);

      expect(results).toHaveLength(2);
      expect(results[0].name).toBe('Project 1');
      expect(results[0].ownerName).toBe('Owner 1');
    });

    it('should return projects even when owner user is missing (LEFT JOIN)', async () => {
      pool.query.mockResolvedValue({
        rows: [
          {
            id: 1,
            name: 'Orphan Project',
            description: 'Owner deleted',
            owner_id: 999,
            owner_name: null,
            created_at: new Date(),
          },
        ],
      });

      const results = await Project.findAll(100);

      expect(results).toHaveLength(1);
      expect(results[0].id).toBe(1);
      expect(results[0].ownerId).toBe(999);
      expect(results[0].ownerName).toBeNull();
    });

    it('should return empty array when user has no projects', async () => {
      pool.query.mockResolvedValue({ rows: [] });

      const results = await Project.findAll(100);

      expect(results).toEqual([]);
    });

    it('should filter soft-deleted projects', async () => {
      pool.query.mockResolvedValue({ rows: [] });

      await Project.findAll(100);

      expect(pool.query).toHaveBeenCalledWith(
        expect.stringContaining('AND p.deleted_at IS NULL'),
        [100]
      );
    });
  });

  describe('fromRow', () => {
    it('should handle row with null owner_name from LEFT JOIN', () => {
      const row = {
        id: 1,
        name: 'Test',
        description: 'Desc',
        owner_id: 999,
        owner_name: null,
        created_at: new Date(),
      };

      const result = Project.fromRow(row);

      expect(result.ownerId).toBe(999);
      expect(result.ownerName).toBeNull();
    });

    it('maps base_branch to baseBranch and defaults missing values to null', () => {
      expect(Project.fromRow({ id: 1, name: 'T', base_branch: 'develop' }).baseBranch)
        .toBe('develop');
      expect(Project.fromRow({ id: 1, name: 'T' }).baseBranch).toBeNull();
    });

    it('maps the merge policy and defaults it for older rows', () => {
      const project = Project.fromRow({
        id: 1,
        name: 'T',
        merge_method: 'rebase',
        merge_require_checks: false,
        merge_checks_required: ['build', 'lint'],
      });
      expect(project.mergeMethod).toBe('rebase');
      expect(project.mergeRequireChecks).toBe(false);
      expect(project.mergeChecksRequired).toEqual(['build', 'lint']);

      const defaults = Project.fromRow({ id: 2, name: 'T' });
      expect(defaults.mergeMethod).toBe('squash');
      expect(defaults.mergeRequireChecks).toBe(true);
      expect(defaults.mergeChecksRequired).toEqual([]);
    });

    it('maps the post-merge verification policy and defaults it off', () => {
      const project = Project.fromRow({
        id: 1,
        name: 'T',
        post_merge_verify: true,
        post_merge_verify_timeout_seconds: 1800,
        post_merge_verify_required_checks: ['smoke'],
      });
      expect(project.postMergeVerify).toBe(true);
      expect(project.postMergeVerifyTimeoutSeconds).toBe(1800);
      expect(project.postMergeVerifyRequiredChecks).toEqual(['smoke']);

      const defaults = Project.fromRow({ id: 2, name: 'T' });
      expect(defaults.postMergeVerify).toBe(false);
      expect(defaults.postMergeVerifyTimeoutSeconds).toBe(900);
      expect(defaults.postMergeVerifyRequiredChecks).toEqual([]);
    });

    it('maps the post-merge deploy environment and defaults it off', () => {
      expect(Project.fromRow({
        id: 1, name: 'T', post_merge_deploy_environment: 'preview',
      }).postMergeDeployEnvironment).toBe('preview');
      expect(Project.fromRow({ id: 1, name: 'T' }).postMergeDeployEnvironment)
        .toBeNull();
    });

    it('maps the post-merge smoke policy and defaults it off', () => {
      const project = Project.fromRow({
        id: 1, name: 'T',
        post_merge_smoke_command: 'npm run smoke',
        post_merge_smoke_timeout_seconds: 1200,
      });
      expect(project.postMergeSmokeCommand).toBe('npm run smoke');
      expect(project.postMergeSmokeTimeoutSeconds).toBe(1200);
      const defaults = Project.fromRow({ id: 2, name: 'T' });
      expect(defaults.postMergeSmokeCommand).toBeNull();
      expect(defaults.postMergeSmokeTimeoutSeconds).toBe(600);
    });

    it('parses a JSONB check list that arrived as a string', () => {
      expect(Project.fromRow({
        id: 1, name: 'T', merge_checks_required: '["build"]',
      }).mergeChecksRequired).toEqual(['build']);
      expect(Project.fromRow({
        id: 1, name: 'T', merge_checks_required: 'not-json',
      }).mergeChecksRequired).toEqual([]);
    });

    it('should handle row with valid owner_name', () => {
      const row = {
        id: 1,
        name: 'Test',
        description: 'Desc',
        owner_id: 100,
        owner_name: 'Admin',
        created_at: new Date(),
      };

      const result = Project.fromRow(row);

      expect(result.ownerId).toBe(100);
      expect(result.ownerName).toBe('Admin');
    });
  });
});

describe('Project.update merge settings (fg-36c)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('keeps the four-argument update when no settings are supplied', async () => {
    pool.query.mockResolvedValue({ rows: [{ id: 1, name: 'T' }] });

    await Project.update(1, 'T', 'D', null);

    expect(pool.query).toHaveBeenCalledWith(
      'UPDATE projects SET name = $1, description = $2, base_branch = $3, updated_at = NOW() WHERE id = $4 RETURNING *',
      ['T', 'D', null, 1]
    );
  });

  it('writes the complete merge policy when settings are supplied', async () => {
    pool.query.mockResolvedValue({
      rows: [{
        id: 1,
        name: 'T',
        merge_method: 'rebase',
        merge_require_checks: false,
        merge_checks_required: ['build'],
      }],
    });

    const result = await Project.update(1, 'T', 'D', 'main', {
      mergeMethod: 'rebase',
      mergeRequireChecks: false,
      mergeChecksRequired: ['build'],
    });

    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('merge_method = $4');
    expect(sql).toContain('merge_checks_required = $6::jsonb');
    expect(params).toEqual([
      'T', 'D', 'main', 'rebase', false, JSON.stringify(['build']),
      false, 900, '[]', null, null, 600, 'enforce', true, false, true, 1,
    ]);
    expect(result).toMatchObject({
      mergeMethod: 'rebase',
      mergeRequireChecks: false,
      mergeChecksRequired: ['build'],
    });
  });
});
