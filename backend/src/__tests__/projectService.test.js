const ProjectService = require('../services/ProjectService');
const Project = require('../models/project');
const { NotFoundError, ForbiddenError, ValidationError } = require('../errors/HttpError');

jest.mock('../models/project', () => ({
  findById: jest.fn(),
  update: jest.fn(),
}));

jest.mock('../services/TicketService', () => ({
  findByProject: jest.fn(),
}));

describe('ProjectService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('BP-51-03: Error types (NotFoundError/ForbiddenError)', () => {
    test('should throw NotFoundError when project not found on update', async () => {
      Project.findById.mockResolvedValue(null);

      await expect(ProjectService.update(1, { name: 'New Name' }, 100))
        .rejects
        .toThrow(NotFoundError);
    });

    test('should throw NotFoundError with correct message', async () => {
      Project.findById.mockResolvedValue(null);

      try {
        await ProjectService.update(1, { name: 'New Name' }, 100);
      } catch (err) {
        expect(err.message).toBe('Project not found');
        expect(err.statusCode).toBe(404);
        expect(err.code).toBe('NOT_FOUND');
      }
    });

    test('should throw ForbiddenError when user is not owner on update', async () => {
      Project.findById.mockResolvedValue({ id: 1, ownerId: 200 });

      await expect(ProjectService.update(1, { name: 'New Name' }, 100))
        .rejects
        .toThrow(ForbiddenError);
    });

    test('should throw ForbiddenError with correct message', async () => {
      Project.findById.mockResolvedValue({ id: 1, ownerId: 200 });

      try {
        await ProjectService.update(1, { name: 'New Name' }, 100);
      } catch (err) {
        expect(err.message).toBe('Unauthorized');
        expect(err.statusCode).toBe(403);
        expect(err.code).toBe('FORBIDDEN');
      }
    });

    test('should not throw on update when user is owner', async () => {
      Project.findById.mockResolvedValue({ id: 1, ownerId: 100 });
      Project.update.mockResolvedValue({ id: 1, name: 'Updated' });

      const result = await ProjectService.update(1, { name: 'Updated' }, 100);
      expect(result).toEqual({ id: 1, name: 'Updated' });
    });
  });

  describe('BP-51-05: Explicit field mapping instead of Object.values', () => {
    test('should pass name and description in correct order regardless of object key order', async () => {
      Project.findById.mockResolvedValue({ id: 1, ownerId: 100 });
      Project.update.mockResolvedValue({ id: 1, name: 'Test', description: 'Desc' });

      // Pass fields in reverse order - Object.values() would get them wrong
      await ProjectService.update(1, { description: 'Desc', name: 'Test' }, 100);

      expect(Project.update).toHaveBeenCalledWith(1, 'Test', 'Desc', null);
    });

    test('should pass the resolved base branch as the fourth argument', async () => {
      Project.findById.mockResolvedValue({ id: 1, ownerId: 100 });
      Project.update.mockResolvedValue({ id: 1 });

      await ProjectService.update(1, { name: 'Alpha', description: 'Beta' }, 100);

      expect(Project.update).toHaveBeenCalledWith(1, 'Alpha', 'Beta', null);
    });

    test('should not be affected by object enumeration order changes', async () => {
      Project.findById.mockResolvedValue({ id: 1, ownerId: 100 });
      Project.update.mockResolvedValue({ id: 1 });

      // Even with many fields, only name and description should be passed
      await ProjectService.update(1, {
        zField: 'z',
        aField: 'a',
        name: 'Correct Name',
        mField: 'm',
        description: 'Correct Description',
      }, 100);

      expect(Project.update).toHaveBeenCalledWith(1, 'Correct Name', 'Correct Description', null);
    });
  });

  describe('base branch override', () => {
    test('keeps the current override when the field is omitted', async () => {
      Project.findById.mockResolvedValue({
        id: 1, ownerId: 100, baseBranch: 'develop',
      });
      Project.update.mockResolvedValue({ id: 1 });

      await ProjectService.update(1, { name: 'Name', description: 'Desc' }, 100);

      expect(Project.update).toHaveBeenCalledWith(1, 'Name', 'Desc', 'develop');
    });

    test('passes an explicit override and clears it with an empty value', async () => {
      Project.findById.mockResolvedValue({ id: 1, ownerId: 100 });
      Project.update.mockResolvedValue({ id: 1 });

      await ProjectService.update(1, { name: 'Name', baseBranch: ' release ' }, 100);
      expect(Project.update).toHaveBeenLastCalledWith(1, 'Name', undefined, 'release');

      await ProjectService.update(1, { name: 'Name', baseBranch: '' }, 100);
      expect(Project.update).toHaveBeenLastCalledWith(1, 'Name', undefined, null);
    });
  });

  describe('merge settings (fg-36c)', () => {
    test('keeps the four-argument update when no merge field is sent', async () => {
      Project.findById.mockResolvedValue({
        id: 1,
        ownerId: 100,
        baseBranch: 'develop',
        mergeMethod: 'squash',
        mergeRequireChecks: true,
        mergeChecksRequired: [],
      });
      Project.update.mockResolvedValue({ id: 1 });

      await ProjectService.update(1, { name: 'Name' }, 100);

      expect(Project.update).toHaveBeenCalledWith(1, 'Name', undefined, 'develop');
    });

    test('merges the request with the current merge settings', async () => {
      Project.findById.mockResolvedValue({
        id: 1,
        ownerId: 100,
        baseBranch: null,
        mergeMethod: 'squash',
        mergeRequireChecks: true,
        mergeChecksRequired: ['build'],
      });
      Project.update.mockResolvedValue({ id: 1 });

      await ProjectService.update(1, {
        name: 'Name',
        mergeMethod: 'rebase',
        mergeChecksRequired: ['build', 'lint'],
      }, 100);

      expect(Project.update).toHaveBeenCalledWith(1, 'Name', undefined, null, {
        mergeMethod: 'rebase',
        mergeRequireChecks: true,
        mergeChecksRequired: ['build', 'lint'],
        postMergeDeployEnvironment: null,
        postMergeSmokeCommand: null,
        postMergeSmokeTimeoutSeconds: 600,
        reviewGateMode: 'enforce',
        reviewRequireDistinctSession: true,
        reviewRequireDistinctModel: false,
        reviewRequireAgentReviewer: true,
      });
    });

    test('exposes post-merge verification settings (fg-36d1)', async () => {
      Project.findById.mockResolvedValue({
        id: 1,
        ownerId: 100,
        mergeMethod: 'squash',
        mergeRequireChecks: true,
        mergeChecksRequired: [],
        postMergeVerify: false,
        postMergeVerifyTimeoutSeconds: 900,
        postMergeVerifyRequiredChecks: [],
      });
      Project.update.mockResolvedValue({ id: 1 });

      await ProjectService.update(1, {
        name: 'Name',
        postMergeVerify: true,
        postMergeVerifyTimeoutSeconds: 1800,
        postMergeVerifyRequiredChecks: ['smoke'],
      }, 100);

      expect(Project.update).toHaveBeenCalledWith(1, 'Name', undefined, null, {
        mergeMethod: 'squash',
        mergeRequireChecks: true,
        mergeChecksRequired: [],
        postMergeVerify: true,
        postMergeVerifyTimeoutSeconds: 1800,
        postMergeVerifyRequiredChecks: ['smoke'],
        postMergeDeployEnvironment: null,
        postMergeSmokeCommand: null,
        postMergeSmokeTimeoutSeconds: 600,
        reviewGateMode: 'enforce',
        reviewRequireDistinctSession: true,
        reviewRequireDistinctModel: false,
        reviewRequireAgentReviewer: true,
      });
    });

    test('sets and clears the deploy-preview environment (fg-114)', async () => {
      Project.findById.mockResolvedValue({
        id: 1,
        ownerId: 100,
        mergeMethod: 'squash',
        mergeRequireChecks: true,
        mergeChecksRequired: [],
        postMergeVerify: true,
        postMergeVerifyTimeoutSeconds: 900,
        postMergeVerifyRequiredChecks: [],
        postMergeDeployEnvironment: 'staging',
      });
      Project.update.mockResolvedValue({ id: 1 });

      await ProjectService.update(1, {
        name: 'Name',
        postMergeDeployEnvironment: '  preview  ',
      }, 100);
      expect(Project.update).toHaveBeenLastCalledWith(
        1, 'Name', undefined, null,
        expect.objectContaining({ postMergeDeployEnvironment: 'preview' }));

      await ProjectService.update(1, {
        name: 'Name',
        postMergeDeployEnvironment: '',
      }, 100);
      expect(Project.update).toHaveBeenLastCalledWith(
        1, 'Name', undefined, null,
        expect.objectContaining({ postMergeDeployEnvironment: null }));
    });

    test('sets and clears the smoke command (fg-115)', async () => {
      Project.findById.mockResolvedValue({
        id: 1,
        ownerId: 100,
        mergeMethod: 'squash',
        mergeRequireChecks: true,
        mergeChecksRequired: [],
        postMergeVerify: true,
        postMergeVerifyTimeoutSeconds: 900,
        postMergeVerifyRequiredChecks: [],
        postMergeDeployEnvironment: null,
        postMergeSmokeCommand: null,
        postMergeSmokeTimeoutSeconds: 600,
      });
      Project.update.mockResolvedValue({ id: 1 });

      await ProjectService.update(1, {
        name: 'Name',
        postMergeSmokeCommand: '  npm run smoke  ',
        postMergeSmokeTimeoutSeconds: 1200,
      }, 100);
      expect(Project.update).toHaveBeenLastCalledWith(
        1, 'Name', undefined, null,
        expect.objectContaining({
          postMergeSmokeCommand: 'npm run smoke',
          postMergeSmokeTimeoutSeconds: 1200,
        }));

      await ProjectService.update(1, {
        name: 'Name',
        postMergeSmokeCommand: '',
      }, 100);
      expect(Project.update).toHaveBeenLastCalledWith(
        1, 'Name', undefined, null,
        expect.objectContaining({ postMergeSmokeCommand: null }));
    });

    test('allows disabling the check gate', async () => {
      Project.findById.mockResolvedValue({
        id: 1,
        ownerId: 100,
        mergeMethod: 'merge',
        mergeRequireChecks: true,
        mergeChecksRequired: [],
      });
      Project.update.mockResolvedValue({ id: 1 });

      await ProjectService.update(1, {
        name: 'Name',
        mergeRequireChecks: false,
      }, 100);

      expect(Project.update).toHaveBeenCalledWith(1, 'Name', undefined, null, {
        mergeMethod: 'merge',
        mergeRequireChecks: false,
        mergeChecksRequired: [],
        postMergeDeployEnvironment: null,
        postMergeSmokeCommand: null,
        postMergeSmokeTimeoutSeconds: 600,
        reviewGateMode: 'enforce',
        reviewRequireDistinctSession: true,
        reviewRequireDistinctModel: false,
        reviewRequireAgentReviewer: true,
      });
    });
  });

  describe('delete', () => {
    test('should throw NotFoundError when project not found', async () => {
      Project.findById.mockResolvedValue(null);

      await expect(ProjectService.delete(1, 100))
        .rejects
        .toThrow(NotFoundError);
    });

    test('should throw ForbiddenError when user is not owner', async () => {
      Project.findById.mockResolvedValue({ id: 1, ownerId: 200 });

      await expect(ProjectService.delete(1, 100))
        .rejects
        .toThrow(ForbiddenError);
    });

    test('should throw ValidationError when project has tickets', async () => {
      Project.findById.mockResolvedValue({ id: 1, ownerId: 100 });
      ProjectService.findByProject = require('../services/TicketService').findByProject;
      require('../services/TicketService').findByProject.mockResolvedValue([{ id: 't1' }]);

      await expect(ProjectService.delete(1, 100))
        .rejects
        .toThrow(ValidationError);
    });
  });
});
