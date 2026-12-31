const Joi = require('joi');

const pathParams = {
  id: Joi.number().integer().positive(),
  ticketId: Joi.number().integer().positive(),
  projectId: Joi.number().integer().positive(),
  agentId: Joi.number().integer().positive(),
  userId: Joi.number().integer().positive(),
  credentialId: Joi.number().integer().positive(),
  deploymentId: Joi.number().integer().positive(),
  environmentId: Joi.number().integer().positive(),
  milestoneId: Joi.number().integer().positive(),
  approvalId: Joi.number().integer().positive(),
  messageId: Joi.number().integer().positive(),
  templateId: Joi.number().integer().positive(),
  attachmentId: Joi.number().integer().positive(),
  criterionId: Joi.string().uuid(),
  attemptId: Joi.string().uuid(),
  buildId: Joi.string().uuid(),
  providerId: Joi.number().integer().positive(),
  proposalId: Joi.string().uuid(),
  refinementId: Joi.string().uuid(),
  draftId: Joi.string().uuid(),
  sampleId: Joi.string().uuid(),
  cohortId: Joi.string().uuid(),
  pauseId: Joi.string().uuid(),
  qaId: Joi.string().uuid(),
};

module.exports = { pathParams };
