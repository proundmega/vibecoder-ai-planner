const Project = require('../models/project');
const { pool } = require('../db');
const TicketService = require('../services/TicketService');
const ProjectAccessService = require('./ProjectAccessService');
const { NotFoundError, ForbiddenError, ValidationError } = require('../errors/HttpError');

class ProjectService {
  async list(userId) {
    return await Project.findAll(userId);
  }

  async getOne(id, userId, role = null) {
    const project = await Project.findById(id);
    if (!project) throw new NotFoundError('Project not found');
    await ProjectAccessService.assertProjectAccess(project, userId, { role });
    return project;
  }

  async create(name, description, userId) {
    return await Project.create(name, description, userId);
  }

  async update(id, data, userId) {
    const project = await Project.findById(id);
    if (!project) throw new NotFoundError('Project not found');
    if (project.ownerId !== userId) throw new ForbiddenError('Unauthorized');

    // Omitted keeps the current override; ''/null clears it.
    const requested = data.baseBranch === undefined ? project.baseBranch : data.baseBranch;
    const baseBranch = typeof requested === 'string' && requested.trim() !== ''
      ? requested.trim()
      : null;

    // fg-36c: omitted merge settings keep their current value; a request that
    // changes any of them sends the complete object so the UPDATE is atomic.
    const mergeRequested = data.mergeMethod !== undefined
      || data.mergeRequireChecks !== undefined
      || data.mergeChecksRequired !== undefined
      || data.postMergeVerify !== undefined
      || data.postMergeVerifyTimeoutSeconds !== undefined
      || data.postMergeVerifyRequiredChecks !== undefined
      || data.postMergeDeployEnvironment !== undefined
      || data.postMergeSmokeCommand !== undefined
      || data.postMergeSmokeTimeoutSeconds !== undefined
      || data.reviewGateMode !== undefined
      || data.reviewRequireDistinctSession !== undefined
      || data.reviewRequireDistinctModel !== undefined
      || data.reviewRequireAgentReviewer !== undefined;
    if (!mergeRequested) {
      return await Project.update(id, data.name, data.description, baseBranch);
    }
    const requestedDeploy = data.postMergeDeployEnvironment === undefined
      ? project.postMergeDeployEnvironment
      : data.postMergeDeployEnvironment;
    const postMergeDeployEnvironment =
      typeof requestedDeploy === 'string' && requestedDeploy.trim() !== ''
        ? requestedDeploy.trim()
        : null;
    const requestedSmoke = data.postMergeSmokeCommand === undefined
      ? project.postMergeSmokeCommand
      : data.postMergeSmokeCommand;
    const postMergeSmokeCommand =
      typeof requestedSmoke === 'string' && requestedSmoke.trim() !== ''
        ? requestedSmoke.trim()
        : null;
    const mergeSettings = {
      mergeMethod: data.mergeMethod ?? project.mergeMethod,
      mergeRequireChecks: data.mergeRequireChecks ?? project.mergeRequireChecks,
      mergeChecksRequired: data.mergeChecksRequired ?? project.mergeChecksRequired,
      postMergeVerify: data.postMergeVerify ?? project.postMergeVerify,
      postMergeVerifyTimeoutSeconds: data.postMergeVerifyTimeoutSeconds
        ?? project.postMergeVerifyTimeoutSeconds,
      postMergeVerifyRequiredChecks: data.postMergeVerifyRequiredChecks
        ?? project.postMergeVerifyRequiredChecks,
      postMergeDeployEnvironment,
      postMergeSmokeCommand,
      postMergeSmokeTimeoutSeconds: data.postMergeSmokeTimeoutSeconds
        ?? project.postMergeSmokeTimeoutSeconds ?? 600,
      reviewGateMode: data.reviewGateMode ?? project.reviewGateMode ?? 'enforce',
      reviewRequireDistinctSession: data.reviewRequireDistinctSession
        ?? project.reviewRequireDistinctSession ?? true,
      reviewRequireDistinctModel: data.reviewRequireDistinctModel
        ?? project.reviewRequireDistinctModel ?? false,
      reviewRequireAgentReviewer: data.reviewRequireAgentReviewer
        ?? project.reviewRequireAgentReviewer ?? true,
    };
    return await Project.update(
      id, data.name, data.description, baseBranch, mergeSettings);
  }

  async delete(id, userId) {
    const project = await Project.findById(id);
    if (!project) throw new NotFoundError('Project not found');
    if (project.ownerId !== userId) throw new ForbiddenError('Unauthorized');

    const tickets = await TicketService.findByProject(id, userId);
    if (tickets.length > 0) {
      throw new ValidationError('Cannot delete project with existing tickets');
    }

    await Project.delete(id);
  }

  async updateMembership(id, userId, _role, _action) {
    await Project.share(id, userId);
    return { success: true };
  }

  async getMemberships(projectId, userId, role = null) {
    // fg-175: always authorize through the loaded-project check; the previous
    // optional gate could be bypassed by calling the service directly.
    await this.getOne(projectId, userId, role);

    const result = await pool.query(
      `SELECT pm.*, u.name as user_name, u.email as user_email 
       FROM project_memberships pm 
       JOIN users u ON pm.user_id = u.id 
       WHERE pm.project_id = $1`,
      [projectId]
    );
    return result.rows;
  }
}

module.exports = new ProjectService();
