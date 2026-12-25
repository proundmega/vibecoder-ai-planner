const Approval = require('../models/approval');
const { pool } = require('../db');
const TicketCompletionService = require('./TicketCompletionService');
const Ticket = require('../models/ticket');
const User = require('../models/user');
const PermissionService = require('../services/PermissionService');
const { ValidationError, NotFoundError, ForbiddenError } = require('../errors/HttpError');

class ApprovalService {
  static async create(ticketId, requestedBy) {
    const ticket = await Ticket.findById(ticketId);
    if (!ticket) {
      throw new NotFoundError('Ticket not found');
    }
    
    const user = await User.find(requestedBy);
    if (!user) {
      throw new NotFoundError('User not found');
    }
    
    if (ticket.status !== 'review') {
      throw new ValidationError('Can only request approval for tickets in review status');
    }
    
    const existing = await Approval.getByTicketAndRequester(ticketId, requestedBy);
    if (existing && existing.status === 'pending') {
      throw new ValidationError('Approval request already pending for this ticket');
    }
    
    return await Approval.create(ticketId, requestedBy);
  }
  
  static async approve(approvalId, approvedBy) {
    const approval = await Approval.findById(approvalId);
    if (!approval) {
      throw new NotFoundError('Approval request not found');
    }
    
    if (approval.status !== 'pending') {
      throw new ValidationError('Approval request is not pending');
    }
    
    const approvedUser = await User.find(approvedBy);
    if (!approvedUser) {
      throw new NotFoundError('Approver not found');
    }
    
    const canApprove = await PermissionService.hasPermission(approvedUser.role, 'APPROVAL_APPROVE');
    if (!canApprove) {
      throw new ForbiddenError('Only project admins, members, or super admins can approve requests');
    }

    const client = await pool.connect();
    let committed = false;
    try {
      await client.query('BEGIN');
      const ticketResult = await client.query(
        'SELECT id, status FROM tickets WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
        [approval.ticket_id]
      );
      if (ticketResult.rows.length === 0) {
        throw new NotFoundError('Ticket not found');
      }
      if (ticketResult.rows[0].status !== 'review') {
        throw new ValidationError('Can only approve tickets in review status');
      }
      const lockedApproval = await Approval.findById(approvalId, client);
      if (!lockedApproval) {
        throw new NotFoundError('Approval request not found');
      }
      if (lockedApproval.status !== 'pending') {
        throw new ValidationError('Approval request is not pending');
      }
      const updated = await Approval.approve(approvalId, approvedBy, client);
      if (!updated) {
        throw new ValidationError('Approval request is not pending');
      }
      await TicketCompletionService.assertCanComplete(approval.ticket_id, { db: client });
      await Ticket.updateStatus(approval.ticket_id, 'done', approvedBy, client);
      await client.query('COMMIT');
      committed = true;
      return updated;
    } catch (error) {
      if (!committed) await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
  
  static async reject(approvalId, approvedBy) {
    const approval = await Approval.findById(approvalId);
    if (!approval) {
      throw new NotFoundError('Approval request not found');
    }
    
    if (approval.status !== 'pending') {
      throw new ValidationError('Approval request is not pending');
    }
    
    const approvedUser = await User.find(approvedBy);
    if (!approvedUser) {
      throw new NotFoundError('Approver not found');
    }
    
    const canReject = await PermissionService.hasPermission(approvedUser.role, 'APPROVAL_REJECT');
    if (!canReject) {
      throw new ForbiddenError('Only project admins, members, or super admins can reject requests');
    }
    
    return await Approval.reject(approvalId, approvedBy);
  }
  
  static async getPendingByRequester(requestedBy) {
    return await Approval.getPendingByRequester(requestedBy);
  }
  
  static async getByTicketId(ticketId) {
    return await Approval.getByTicketId(ticketId);
  }
  
  static async getAll(filters = {}) {
    const { status, page = 1, perPage = 20 } = filters;
    const offset = (page - 1) * perPage;
    
    let whereClause = '1=1';
    const params = [];
    
    if (status) {
      params.push(status);
      whereClause += ` AND status = $${params.length}`;
    }
    
    const result = await Approval.pool.query(
      `SELECT * FROM approval_requests WHERE ${whereClause} ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, perPage, offset]
    );
    
    const countResult = await Approval.pool.query(
      `SELECT COUNT(*) as total FROM approval_requests WHERE ${whereClause}`,
      params
    );
    
    return {
      approvals: result.rows,
      pagination: {
        page: parseInt(page),
        perPage: parseInt(perPage),
        total: parseInt(countResult.rows[0].total)
      }
    };
  }
}

module.exports = ApprovalService;
