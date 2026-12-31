const TicketService = require('../services/TicketService');
const User = require('../models/user');
const PermissionService = require('../services/PermissionService');
const ApprovalService = require('../services/ApprovalService');
 const MessageService = require('../services/MessageService');
const { redactText, redactPayload } = require('../utils/harnessRedaction');
const { extractBugFixSignal } = require('../utils/qaSignals');

async function getTicket(req, res, next) {
  try {
    const ticket = await TicketService.getOne(
      req.params.ticketId, req.user.userId, req.user.role);
    res.json({ success: true, data: ticket });
  } catch (error) {
    next(error);
  }
}

async function createTicket(req, res, next) {
  try {
    const { projectId, title, description, priority, template, acceptanceCriteria, smallFix } = req.body;
    const bugFix = extractBugFixSignal(req.body);
    const ticket = await TicketService.create(projectId, title, description, priority, req.user.userId, {
      template,
      acceptanceCriteria,
      smallFix,
      ...(bugFix.present ? { isBugFix: bugFix.value } : {}),
      role: req.user.role,
    });
    res.status(201).json({ success: true, data: ticket });
  } catch (error) {
    next(error);
  }
}

async function updateTicket(req, res, next) {
  try {
    const ticket = await TicketService.getOne(
      req.params.ticketId, req.user.userId, req.user.role, { forWrite: true });
    const user = await User.find(req.user.userId);
    
    const userRole = user?.role || req.user.role || 'member';
    const canUpdate = await PermissionService.hasPermission(userRole, 'TICKET_UPDATE');
    if (!canUpdate && ticket.owner_id !== req.user.userId) {
      return res.status(403).json({ 
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'AI agents can only update their own tickets',
        },
      });
    }
    
    const allowedFields = [
      'title', 'description', 'status', 'priority', 'assigneeId', 'prUrl',
      'milestoneId', 'estimate', 'dependsOn',
    ];
    const filteredUpdates = {};
    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        filteredUpdates[field] = req.body[field];
      }
    }
    const bugFix = extractBugFixSignal(req.body);
    if (bugFix.present) filteredUpdates.isBugFix = bugFix.value;

    // Agent credentials may submit a review ticket for approval through the
    // status route, but never mark it done directly through a generic update.
    if (req.agent && filteredUpdates.status === 'done') {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_STATUS',
          message: 'AI agents must submit a review ticket for approval, not mark it done',
        },
      });
    }
    
    const updatedTicket = await TicketService.update(
      req.params.ticketId,
      filteredUpdates,
      req.user.userId,
      userRole,
      {
        type: req.agent ? 'agent' : 'user',
        agentId: req.agent ? req.agent.id : null,
      }
    );
    res.json({ success: true, data: updatedTicket });
  } catch (error) {
    next(error);
  }
}

async function deleteTicket(req, res, next) {
  try {
    await TicketService.delete(req.params.ticketId, req.user.userId, req.user.role);
    res.json({ success: true, data: { message: 'Ticket deleted' } });
  } catch (error) {
    next(error);
  }
}

async function archiveTicket(req, res, next) {
  try {
    await TicketService.archive(req.params.ticketId, req.user.userId, req.user.role);
    res.json({ success: true, data: { message: 'Ticket archived' } });
  } catch (error) {
    next(error);
  }
}

async function restoreTicket(req, res, next) {
  try {
    await TicketService.restore(req.params.ticketId, req.user.userId, req.user.role);
    res.json({ success: true, data: { message: 'Ticket restored' } });
  } catch (error) {
    next(error);
  }
}

async function getProjectTickets(req, res, next) {
  try {
    let tickets;
    if (req.query.status) {
      tickets = await TicketService.findByStatus(
        req.params.projectId,
        req.query.status,
        req.query.phase || null,
        { userId: req.user.userId, role: req.user.role }
      );
    } else if (req.query.archived === 'true' || req.query.archived === '1') {
      tickets = await TicketService.findArchivedByProject(
        req.params.projectId, req.user.userId, req.user.role);
    } else {
      tickets = await TicketService.findByProject(
        req.params.projectId, req.user.userId, req.user.role);
    }
    res.json({ success: true, data: tickets });
  } catch (error) {
    next(error);
  }
}

async function getBacklogTickets(req, res, next) {
  try {
    const tickets = await TicketService.findBacklog(
      req.params.projectId,
      { userId: req.user.userId, role: req.user.role }
    );
    res.json({ success: true, data: tickets });
  } catch (error) {
    next(error);
  }
}

async function getTicketComments(req, res, next) {
  try {
    const comments = await TicketService.getComments(req.params.ticketId, req.user.userId);
    res.json({ success: true, data: comments });
  } catch (error) {
    next(error);
  }
}

async function addComment(req, res, next) {
  try {
    const { content } = req.body;
    const comment = await TicketService.addComment(req.params.ticketId, content, req.user.userId);
    res.status(201).json({ success: true, data: comment });
  } catch (error) {
    next(error);
  }
}

async function changeStatus(req, res, next) {
  try {
    const { status } = req.body;
    const ticket = await TicketService.getOne(
      req.params.ticketId, req.user.userId, req.user.role, { forWrite: true });

    // Every agent credential goes through approval for done, regardless of the
    // node owner's database role. Otherwise a project_admin owner would bypass
    // the approval branch and move review -> done directly (fg-54 D10).
    if (req.agent && status === 'done') {
      if (ticket.status !== 'review') {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_STATUS',
            message: 'AI agents can only submit for review, not mark as done',
          },
        });
      }

      const approval = await ApprovalService.create(req.params.ticketId, req.user.userId);
      return res.json({
        success: true,
        data: { message: 'Approval request submitted. Awaiting review.', approval },
      });
    }
    
    await TicketService.updateStatus(
      req.params.ticketId,
      status,
      req.user.userId,
      req.user.role,
      {
        type: req.agent ? 'agent' : 'user',
        agentId: req.agent ? req.agent.id : null,
      }
    );
    res.json({ success: true, data: { message: 'Status updated', status } });
  } catch (error) {
    next(error);
  }
}

async function pickUpTicket(req, res, next) {
  try {
    const { ticketId } = req.params;
    // Only node/runtime credentials pick up tickets; operator JWTs release.
    if (!req.runtime) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Node runtime credentials required to pick up a ticket',
        },
      });
    }

    const operatorId = req.user && req.user.userId;
    const actor = { runtimeId: req.runtime.id, operatorId };
    const result = await TicketService.pickUpTicket(ticketId, actor);
    res.json({
      success: true,
      data: {
        id: result.id,
        title: result.title,
        status: result.status,
        assignedRuntimeId: result.assigned_runtime_id,
        lockedAt: result.locked_at,
      },
    });
  } catch (error) {
    next(error);
  }
}

async function releaseTicket(req, res, next) {
  try {
    const { ticketId } = req.params;

    if (req.runtime) {
      const result = await TicketService.releaseTicket(ticketId, { runtimeId: req.runtime.id });
      return res.json({
        success: true,
        data: {
          id: result.id,
          title: result.title,
          status: result.status,
          assignedRuntimeId: result.assigned_runtime_id,
          lockedAt: result.locked_at,
        },
      });
    }

    const user = await User.find(req.user.userId);
    const userRole = user?.role || req.user.role || 'member';
    // TICKET_UPDATE is granted to the base `user` role, so releasing an
    // agent-assigned ticket needs the operator-level PROJECT_UPDATE instead.
    const canRelease = await PermissionService.hasPermission(userRole, 'PROJECT_UPDATE');

    if (!canRelease) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'PROJECT_UPDATE permission required to release a ticket',
        },
      });
    }

    const result = await TicketService.releaseTicket(ticketId, { operatorId: req.user.userId, role: userRole });
    res.json({
      success: true,
      data: {
        id: result.id,
        title: result.title,
        status: result.status,
        assignedRuntimeId: result.assigned_runtime_id,
        lockedAt: result.locked_at,
      },
    });
  } catch (error) {
    next(error);
  }
}

async function getMessages(req, res, next) {
  try {
    const { ticketId } = req.params;
    const limit = parseInt(req.query.limit) || 50;

    const messages = await MessageService.getTicketMessages(ticketId, limit);
    res.json({ success: true, data: messages });
  } catch (error) {
    next(error);
  }
}

async function postMessage(req, res, next) {
  try {
    const { ticketId } = req.params;
    const { messageType, content } = req.body;

    if (!messageType || !content) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'messageType and content are required',
        },
      });
    }

    const userId = req.agent?.owner_id || req.user?.userId;
    // Agent-authored messages are a persisted boundary: strip credential
    // formats and high-confidence PII even if a supervisor regression missed
    // them. Human comments keep their text.
    const safeContent = req.agent ? redactText(content) : content;
    const safeMetadata = req.agent
      ? redactPayload(req.body.metadata || {}).payload
      : (req.body.metadata || {});
    const message = await MessageService.postMessage(
      ticketId,
      userId,
      messageType,
      safeContent,
      safeMetadata
    );

    res.status(201).json({ success: true, data: message });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  getTicket,
  createTicket,
  updateTicket,
  deleteTicket,
  archiveTicket,
  restoreTicket,
  getProjectTickets,
  getBacklogTickets,
  getTicketComments,
  addComment,
  changeStatus,
  pickUpTicket,
  releaseTicket,
  getMessages,
  postMessage,
};
