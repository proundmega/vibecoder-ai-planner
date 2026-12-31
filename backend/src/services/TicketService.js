const Ticket = require('../models/ticket');
const Project = require('../models/project');
const User = require('../models/user');
const { pool } = require('../db');
const logger = require('../utils/logger');
const PermissionService = require('../services/PermissionService');
const TicketPlanningService = require('../services/TicketPlanningService');
const TicketAttachmentService = require('../services/TicketAttachmentService');
const DependencyService = require('../services/DependencyService');
const TicketReadinessService = require('../services/TicketReadinessService');
const ProjectAccessService = require('../services/ProjectAccessService');
const TicketCompletionService = require('./TicketCompletionService');
const { phaseForStatusChange } = require('../constants/ticketPhases');
const { ValidationError, NotFoundError, ForbiddenError, ConflictError, ReadinessError } = require('../errors/HttpError');
const { extractBugFixSignal } = require('../utils/qaSignals');

/** Best-effort QA queue sync for every ticket status write path. */
async function syncQaForTicketStatus(ticketId, status) {
  try {
    const QaVerificationService = require('./QaVerificationService');
    if (status === 'review') {
      await QaVerificationService.enqueueForTicket(ticketId);
    } else {
      await QaVerificationService.cancelForTicket(ticketId, 'ticket_not_review');
    }
  } catch (error) {
    logger.debug?.(`QA sync skipped for ticket ${ticketId} (${status}): ${error.message}`);
  }
}

class TicketService {
  /**
   * fg-45: creation stays permissive. Optional template/acceptance/small-fix
   * inputs seed planning state but never fail for readiness reasons. A failure
   * after the draft insert is compensated by removing the draft.
   */
  async create(projectId, title, description, priority, userId, options = {}) {
    const externalClient = options.client || null;
    const db = externalClient || pool;
    const project = externalClient
      ? await Project.findById(projectId, externalClient)
      : await Project.findById(projectId);
    if (!project) throw new NotFoundError('Project not found');

    const role = options.role || 'member';
    const hasCriteria = Array.isArray(options.acceptanceCriteria)
      && options.acceptanceCriteria.length > 0;

    // Validate every member-scoped option BEFORE creating the draft. Otherwise
    // a 403 after Ticket.create() leaves an orphan draft for a rejected
    // request. Template application keeps its pre-existing create policy; the
    // optional criteria seed is best-effort and does not fail the create.
    if (hasCriteria) {
      await ProjectAccessService.assertProjectMember(userId, projectId, { role });
    }
    if (options.smallFix && options.smallFix.reason) {
      const canOverride = await PermissionService.hasPermission(role, 'TICKET_READINESS_OVERRIDE');
      if (!canOverride) {
        throw new ForbiddenError('TICKET_READINESS_OVERRIDE is required to record a small-fix exemption');
      }
      await ProjectAccessService.assertProjectMember(userId, projectId, { role });
    }

    const bugFixSignal = extractBugFixSignal(options);
    const createOptions = bugFixSignal.present ? { isBugFix: bugFixSignal.value } : {};
    const ticket = await Ticket.create(
      projectId, title, description, priority, userId, db, createOptions);

    try {
      // Criteria are inserted before applying a template so a specification's
      // seed step sees a non-empty table and does not duplicate them.
      if (hasCriteria) {
        await TicketReadinessService.addCriteria(ticket.id, options.acceptanceCriteria, {
          type: 'user',
          userId,
          role,
        });
      }
      if (options.template) {
        if (options.client) {
          await TicketPlanningService.applyTemplate(
            ticket.id,
            options.template,
            userId,
            role,
            { client: options.client }
          );
        } else {
          await TicketPlanningService.applyTemplate(ticket.id, options.template, userId, role);
        }
      }
      if (options.smallFix && options.smallFix.reason) {
        await TicketReadinessService.smallFix(ticket.id, options.smallFix.reason, {
          type: 'user',
          userId,
          role,
        });
      }
    } catch (error) {
      // The prechecks cover authorization, but a DB/template failure can still
      // happen after the insert. Compensate so a rejected create does not leave
      // a visible draft. Fall back to a soft delete if the hard delete is
      // blocked by a foreign key.
      try {
        await db.query('DELETE FROM tickets WHERE id = $1', [ticket.id]);
      } catch (cleanupError) {
        logger.warn(
          `[readiness] could not delete draft ticket ${ticket.id} after create failure: ${cleanupError.message}`
        );
        await Ticket.delete(ticket.id).catch(softError => {
          logger.warn(
            `[readiness] could not soft-delete draft ticket ${ticket.id}: ${softError.message}`
          );
        });
      }
      throw error;
    }

    return ticket;
  }

  async findByProject(projectId, userId, role = null) {
    const project = await Project.findById(projectId);
    if (!project) throw new NotFoundError('Project not found');
    await ProjectAccessService.assertProjectAccess(project, userId, { role });

    return DependencyService.enrich(await Ticket.findByProject(projectId, userId, role));
  }

  async findByStatus(projectId, status, phase = null, actor = {}) {
    const project = await Project.findById(projectId);
    if (!project) throw new NotFoundError('Project not found');
    const userId = actor?.userId ?? actor?.operatorId ?? null;
    const role = actor?.role ?? null;
    await ProjectAccessService.assertProjectAccess(project, userId, { role });
    return DependencyService.enrich(
      await Ticket.findByStatus(projectId, status, phase, userId, role));
  }

  async findArchivedByProject(projectId, userId, role = null) {
    const project = await Project.findById(projectId);
    if (!project) throw new NotFoundError('Project not found');
    await ProjectAccessService.assertProjectAccess(project, userId, { role });

    return DependencyService.enrich(await Ticket.findArchivedByProject(projectId, userId, role));
  }

  /**
   * Agent execution view: only dependency-ready backlog tickets.
   */
  async findBacklog(projectId, actor = null) {
    let tickets;
    if (actor) {
      const project = await Project.findById(projectId);
      if (!project) throw new NotFoundError('Project not found');
      const userId = actor.userId ?? actor.operatorId ?? null;
      const role = actor.role ?? null;
      await ProjectAccessService.assertProjectAccess(project, userId, { role });
      tickets = await Ticket.findByStatus(projectId, 'backlog', null, userId, role);
    } else {
      // Trusted internal scheduler path; explicit scheduler query so the
      // general model read stays fail-closed without a caller identity.
      tickets = await Ticket.findByStatusForScheduler(projectId, 'backlog');
    }
    await DependencyService.enrich(tickets);
    const dependencyReady = tickets.filter(ticket => ticket.ready !== false);

    // In enforce mode an unready ticket must not starve the queue: the agent
    // only fetches a small batch and stops at the first rejection. Exclude
    // unready tickets here so a ready ticket later in the list is still
    // reached. warn/off keep the previous behaviour (the gate allows them).
    if (TicketReadinessService.gateMode() === 'enforce') {
      const readyIds = new Set(
        (await TicketReadinessService.filterReadyForExecution(
          dependencyReady.map(ticket => ticket.id)
        )).map(id => String(id))
      );
      const ready = dependencyReady.filter(ticket => readyIds.has(String(ticket.id)));
      return this.excludeWorkPlannedTickets(ready);
    }
    return this.excludeWorkPlannedTickets(dependencyReady);
  }

  /**
   * fg-40: fixed-runtime backlog pickup must not race an active orchestrated
   * work plan on the same ticket. Taskless tickets without a plan are returned
   * unchanged; terminal/cancelled plans release the ticket again.
   */
  async excludeWorkPlannedTickets(tickets) {
    if (!Array.isArray(tickets) || tickets.length === 0) return tickets;
    const ids = tickets.map((ticket) => ticket && ticket.id).filter(Boolean);
    if (ids.length === 0) return tickets;
    const result = await pool.query(
      `SELECT DISTINCT ticket_id
         FROM work_plans
        WHERE ticket_id = ANY($1::bigint[])
          AND status IN (
            'pending_approval', 'approved', 'running', 'integrating'
          )`,
      [ids]
    );
    const blocked = new Set((result?.rows || []).map((row) => String(row.ticket_id)));
    if (blocked.size === 0) return tickets;
    return tickets.filter((ticket) => !blocked.has(String(ticket.id)));
  }

  async getOne(id, userId, role = null, options = {}) {
    const ticket = await Ticket.findById(id);
    if (!ticket) throw new NotFoundError('Ticket not found');

    const project = await Project.findById(ticket.projectId);
    if (!project) throw new NotFoundError('Project not found');
    if (options && options.forWrite) {
      const allowed = await this.canActOnTicketProject(ticket, { operatorId: userId, role });
      if (!allowed) throw new ForbiddenError('Not a project member');
    } else {
      const ticketOwnerId = ticket.ownerId ?? ticket.owner_id;
      const isTicketOwner = userId !== undefined && userId !== null
        && ticketOwnerId !== undefined && ticketOwnerId !== null
        && String(ticketOwnerId) === String(userId);
      if (!isTicketOwner) {
        await ProjectAccessService.assertProjectAccess(project, userId, { role });
      }
    }

    await DependencyService.enrich([ticket]);

    const planning = await TicketPlanningService.getPlanningForTicket(ticket, userId);
    const attachments = await TicketAttachmentService.list(ticket.id, userId);

    // findById() selects the tickets row only, so resolve the assignee's
    // display name here for the ticket detail view.
    const assignee = ticket.assigneeId ? await User.find(ticket.assigneeId) : null;

    return {
      ...ticket,
      assigneeName: assignee?.name || null,
      planning,
      attachments: attachments.map(a => ({
        id: a.id,
        filename: a.filename,
        contentType: a.content_type,
        sizeBytes: a.size_bytes,
        uploadedBy: a.uploaded_by_name || null,
        uploadedAt: a.created_at,
      })),
    };
  }

  /**
   * Resolve the owning user and role for a runtime. Node credentials carry the
   * runtime id; the owner role is used for the admin bypass.
   */
  async resolveRuntimeActor({ runtimeId, operatorId, role }) {
    if (role !== undefined) return { runtimeId, operatorId, role };
    const result = await pool.query(
      `SELECT n.owner_id, u.role
         FROM agent_runtimes r
         JOIN agent_nodes n ON n.id = r.node_id
         LEFT JOIN users u ON u.id = n.owner_id
        WHERE r.id = $1`,
      [runtimeId]
    );
    const row = result.rows[0] || {};
    return { runtimeId, operatorId: operatorId || row.owner_id, role: row.role };
  }

  /**
   * bp-133 FR4: a ticket write requires project scope. Allowed actors are the
   * ticket owner, the project owner, an active project member, or an admin
   * bypass (project_admin/super_admin) — matching the existing permission
   * policy while closing the cross-project gap.
   */
  async canActOnTicketProject(ticket, actor = {}) {
    const role = actor.role || 'member';
    if (role === 'super_admin' || role === 'project_admin') return true;

    const userId = actor.operatorId ?? actor.userId;
    const ownerId = ticket.ownerId ?? ticket.owner_id;
    const projectId = ticket.projectId ?? ticket.project_id;

    if (userId && String(ownerId) === String(userId)) return true;

    const project = await Project.findById(projectId);
    if (!project) throw new NotFoundError('Project not found');
    if (userId && String(project.ownerId) === String(userId)) return true;
    if (!userId) return false;

    const membership = await pool.query(
      'SELECT 1 FROM project_memberships WHERE project_id = $1 AND user_id = $2',
      [projectId, userId]
    );
    return membership.rows.length > 0;
  }

  async update(id, data, userId, userRole, actorMeta = {}) {
    const ticket = await Ticket.findById(id);
    if (!ticket) throw new NotFoundError('Ticket not found');

    const role = userRole || 'member';
    
    // Permission check: roles with TICKET_UPDATE can edit, users can only edit their own
    const canUpdate = await PermissionService.hasPermission(role, 'TICKET_UPDATE');
    if (!canUpdate && ticket.ownerId !== userId) {
      throw new ForbiddenError('Unauthorized to edit this ticket');
    }

    if (!(await this.canActOnTicketProject(ticket, { operatorId: userId, role }))) {
      throw new ForbiddenError('Unauthorized: not a member of this ticket\'s project');
    }

    if (ticket.archivedAt) {
      throw new ConflictError('Archived tickets must be restored before editing');
    }

    // Validate title not empty (if being updated)
    if (data.title !== undefined && data.title !== null && !data.title.trim()) {
      throw new ValidationError('Title cannot be empty');
    }

    // Validate assignee is in same project (if changing assignee)
    if (data.assigneeId !== undefined && data.assigneeId !== null && data.assigneeId !== ticket.assigneeId) {
      const assignee = await User.find(data.assigneeId);
      if (!assignee) throw new NotFoundError('Assignee not found');
      
      const project = await Project.findById(ticket.projectId);
      if (!project) throw new NotFoundError('Project not found');
      
      
      // The project owner is implicitly assignable even without a membership row.
      const isProjectOwner = String(project.ownerId) === String(data.assigneeId);
      if (!isProjectOwner) {
        const projectMember = await pool.query(
          'SELECT 1 FROM project_memberships WHERE project_id = $1 AND user_id = $2',
          [ticket.projectId, data.assigneeId]
        );
        if (projectMember.rows.length === 0) {
          throw new ValidationError('Assignee is not a member of this project');
        }
      }
    }

    // Canonical names are camelCase; snake_case is accepted for older internal callers.
    const milestoneId = data.milestoneId !== undefined ? data.milestoneId : data.milestone_id;
    const dependsOn = data.dependsOn !== undefined ? data.dependsOn : data.depends_on;
    const bugFixSignal = extractBugFixSignal(data);
    const isBugFix = bugFixSignal.present ? bugFixSignal.value : undefined;

    // Validate milestone exists and belongs to same project (if changing)
    if (milestoneId !== undefined && milestoneId !== null) {
      const milestoneCheck = await pool.query(
        'SELECT id FROM milestones WHERE id = $1 AND project_id = $2',
        [milestoneId, ticket.projectId]
      );
      if (milestoneCheck.rows.length === 0) {
        throw new NotFoundError('Milestone not found or does not belong to this project');
      }
    }

    if (data.estimate !== undefined) {
      if (data.estimate !== null && (!Number.isInteger(data.estimate) || data.estimate <= 0)) {
        throw new ValidationError('Estimate must be a positive integer');
      }
    }

    if (dependsOn !== undefined && dependsOn !== null && Array.isArray(dependsOn)) {
      // Use the explicit write-policy graph query: canActOnTicketProject above
      // permits project_admin and ticket-owner non-members, whom the read
      // predicate intentionally filters out.
      const projectTickets = await Ticket.findByProjectForDependencyGraph(
        ticket.projectId, userId, role);
      await this.hasCircularDependency(id, dependsOn, projectTickets);
    }

    const updates = {
      title: data.title,
      description: data.description,
      status: data.status,
      priority: data.priority,
      assigneeId: data.assigneeId,
      prUrl: data.prUrl,
      milestoneId,
      estimate: data.estimate,
      dependsOn,
      isBugFix,
    };

    const actor = {
      type: actorMeta.type || 'user',
      userId,
      agentId: actorMeta.agentId || null,
      role,
    };

    if (data.status === 'done') {
      const client = await pool.connect();
      let committed = false;
      try {
        await client.query('BEGIN');
        const locked = await client.query(
          'SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
          [id]
        );
        if (locked.rows.length === 0) throw new NotFoundError('Ticket not found');
        const lockedTicket = locked.rows[0];
        if (lockedTicket.archived_at) {
          throw new ConflictError('Archived tickets must be restored before editing');
        }
        const contentUpdates = { ...updates };
        delete contentUpdates.status;
        const hasContentChange = [
          'title', 'description', 'priority', 'assigneeId', 'prUrl',
          'milestoneId', 'estimate', 'dependsOn', 'isBugFix',
        ].some(key => contentUpdates[key] !== undefined);
        if (hasContentChange) {
          await Ticket.update(id, contentUpdates, client);
        }
        // Re-evaluate readiness after content edits BEFORE the completion gate:
        // a failing edit clears plan approval inside this transaction and the
        // gate must see that cleared fact (or the whole write rolls back).
        if (data.title !== undefined || data.description !== undefined) {
          await TicketReadinessService.refreshReadyState(id, actor, { db: client });
        }
        if (lockedTicket.status === 'review') {
          await TicketCompletionService.assertCanComplete(id, { db: client });
        }
        const updated = await Ticket.update(id, { status: 'done' }, client);
        await client.query('COMMIT');
        committed = true;
        await syncQaForTicketStatus(id, 'done');
        return updated;
      } catch (error) {
        if (!committed) await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }

    const entersExecution = data.status === 'in_progress' && ticket.status !== 'in_progress';
    if (!entersExecution) {
      // Single SQL round-trip; returns the persisted ticket.
      const updated = await Ticket.update(id, updates);
      // Content edits can satisfy or invalidate the approved plan. Approval is
      // content-bound: a failing edit clears it and requires re-approval.
      if (data.title !== undefined || data.description !== undefined) {
        await TicketReadinessService.refreshReadyState(id, actor);
      }
      // Normal build/review updates write the status directly (PUT
      // /tickets/:id); keep QA lifecycle hooks aligned with updateStatus and
      // phase transitions, including head/PR updates on an existing review.
      if (data.status !== undefined) {
        await syncQaForTicketStatus(id, data.status);
      } else if (ticket.status === 'review' && data.prUrl !== undefined) {
        await syncQaForTicketStatus(id, 'review');
      }
      return updated;
    }

    const client = await pool.connect();
    let committed = false;
    let readiness = null;
    try {
      await client.query('BEGIN');
      const locked = await client.query(
        'SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
        [id]
      );
      if (locked.rows.length === 0) throw new NotFoundError('Ticket not found');
      if (locked.rows[0].archived_at) {
        throw new ConflictError('Archived tickets must be restored before editing');
      }

      await DependencyService.assertReady(id, {
        client,
        lock: true,
        dependsOn,
        action: 'ticket_update',
      });

      // Apply content first, then evaluate, then start. Otherwise a request
      // that edits the plan and sets in_progress in one round-trip would gate
      // the old content and write the new content with a stale approval.
      const contentUpdates = { ...updates };
      delete contentUpdates.status;
      const hasContentChange = [
        'title', 'description', 'priority', 'assigneeId', 'prUrl',
        'milestoneId', 'estimate', 'dependsOn', 'isBugFix',
      ].some(key => contentUpdates[key] !== undefined);
      if (hasContentChange) {
        await Ticket.update(id, contentUpdates, client);
      }

      readiness = await TicketReadinessService.assertReadyForExecution(id, {
        toStatus: 'in_progress',
        source: 'ticket_update',
        actor,
        db: client,
      });
      const updated = await Ticket.update(id, { status: 'in_progress' }, client);
      await client.query('COMMIT');
      committed = true;
      await TicketReadinessService.refreshReadyState(id, actor);
      if (readiness && readiness.blocked) await TicketReadinessService.emitBlocked(readiness);
      await syncQaForTicketStatus(id, 'in_progress');
      return updated;
    } catch (error) {
      if (!committed) await client.query('ROLLBACK');
      if (error instanceof ReadinessError) await TicketReadinessService.emitBlocked(error.result);
      throw error;
    } finally {
      client.release();
    }
  }

  async _assertCanRemoveTicket(ticket, userId, userRole) {
    const role = userRole || 'member';
    const canDelete = await PermissionService.hasPermission(role, 'TICKET_DELETE');
    if (!canDelete && ticket.ownerId !== userId) {
      throw new ForbiddenError('Forbidden');
    }

    if (!(await this.canActOnTicketProject(ticket, { operatorId: userId, role }))) {
      throw new ForbiddenError('Unauthorized: not a member of this ticket\'s project');
    }

    return role;
  }

  async archive(id, userId, userRole) {
    const ticket = await Ticket.findById(id);
    if (!ticket) throw new NotFoundError('Ticket not found');

    await this._assertCanRemoveTicket(ticket, userId, userRole);

    if (ticket.status !== 'done') {
      throw new ConflictError('Only completed tickets can be archived');
    }
    if (ticket.archivedAt) {
      throw new ConflictError('Ticket is already archived');
    }

    const archived = await Ticket.archive(id);
    if (archived === false) {
      // Re-check the guarded UPDATE's zero-row outcome.
      const current = await Ticket.findById(id);
      if (!current) throw new NotFoundError('Ticket not found');
      if (current.status !== 'done') {
        throw new ConflictError('Only completed tickets can be archived');
      }
      if (current.archivedAt) throw new ConflictError('Ticket is already archived');
      throw new ConflictError('Ticket changed while it was being archived. Please retry.');
    }
  }

  async restore(id, userId, userRole) {
    const ticket = await Ticket.findById(id);
    if (!ticket) throw new NotFoundError('Ticket not found');

    await this._assertCanRemoveTicket(ticket, userId, userRole);

    if (!ticket.archivedAt) {
      throw new ConflictError('Ticket is not archived');
    }

    const restored = await Ticket.restore(id);
    if (restored === false) {
      const current = await Ticket.findById(id);
      if (!current) throw new NotFoundError('Ticket not found');
      if (!current.archivedAt) throw new ConflictError('Ticket is not archived');
      throw new ConflictError('Ticket changed while it was being restored. Please retry.');
    }
  }

  async delete(id, userId, userRole) {
    const ticket = await Ticket.findById(id);
    if (!ticket) throw new NotFoundError('Ticket not found');

    await this._assertCanRemoveTicket(ticket, userId, userRole);

    // Work-in-progress tickets are protected from deletion. Move the ticket
    // back to backlog first (in_progress -> backlog is an allowed transition).
    if (ticket.status === 'in_progress') {
      throw new ConflictError(
        'Cannot delete a ticket that is in progress. Move it to backlog first.'
      );
    }
    if (ticket.status === 'done') {
      throw new ConflictError(
        'Completed tickets must be archived instead of deleted.'
      );
    }

    const deleted = await Ticket.delete(id);
    if (deleted === false) {
      // The ticket changed between the checks above and the guarded UPDATE.
      // Report the current state rather than pretending the delete succeeded.
      const current = await Ticket.findById(id);
      if (!current) throw new NotFoundError('Ticket not found');
      if (current.status === 'in_progress') {
        throw new ConflictError(
          'Cannot delete a ticket that is in progress. Move it to backlog first.'
        );
      }
      if (current.status === 'done') {
        throw new ConflictError(
          'Completed tickets must be archived instead of deleted.'
        );
      }
      throw new ConflictError('Ticket changed while it was being deleted. Please retry.');
    }
  }

  async updateStatus(ticketId, status, userId, userRole = null, actorMeta = {}) {
    if (status === 'done') {
      const client = await pool.connect();
      let committed = false;
      try {
        await client.query('BEGIN');
        const locked = await client.query(
          'SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
          [ticketId]
        );
        if (locked.rows.length === 0) throw new NotFoundError('Ticket not found');
        const lockedTicket = locked.rows[0];
        if (lockedTicket.archived_at) {
          throw new ConflictError('Archived tickets must be restored before changing status');
        }
        if (lockedTicket.status === 'review') {
          await TicketCompletionService.assertCanComplete(ticketId, { db: client });
        }
        await Ticket.updateStatus(ticketId, status, userId, client);
        await client.query('COMMIT');
        committed = true;
        return undefined;
      } catch (error) {
        if (!committed) await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }
    if (status !== 'in_progress') {
      const ticket = await Ticket.findById(ticketId);
      if (!ticket) throw new NotFoundError('Ticket not found');
      if (ticket.archivedAt) {
        throw new ConflictError('Archived tickets must be restored before changing status');
      }
      const updated = await Ticket.updateStatus(ticketId, status, userId);
      if (status === 'review') {
        try {
          await require('./QaVerificationService').enqueueForTicket(ticketId);
        } catch (error) {
          logger?.debug?.(`QA enqueue skipped for ticket ${ticketId}: ${error.message}`);
        }
      } else if (status !== 'review') {
        try {
          await require('./QaVerificationService').cancelForTicket(
            ticketId, 'ticket_not_review');
        } catch (error) {
          logger?.debug?.(`QA cancel skipped for ticket ${ticketId}: ${error.message}`);
        }
      }
      return updated;
    }

    const client = await pool.connect();
    let committed = false;
    try {
      await client.query('BEGIN');
      const locked = await client.query(
        'SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
        [ticketId]
      );
      if (locked.rows.length === 0) throw new NotFoundError('Ticket not found');
      if (locked.rows[0].archived_at) {
        throw new ConflictError('Archived tickets must be restored before changing status');
      }

      await DependencyService.assertReady(ticketId, {
        client,
        lock: true,
        action: 'status_transition',
      });
      const readiness = await TicketReadinessService.assertReadyForExecution(ticketId, {
        toStatus: 'in_progress',
        source: 'status_transition',
        actor: {
          type: actorMeta.type || 'user',
          userId,
          agentId: actorMeta.agentId || null,
          role: userRole || 'member',
        },
        db: client,
      });
      await Ticket.updateStatus(ticketId, status, userId, client);
      await client.query('COMMIT');
      committed = true;
      if (readiness && readiness.blocked) await TicketReadinessService.emitBlocked(readiness);
    } catch (error) {
      if (!committed) await client.query('ROLLBACK');
      if (error instanceof ReadinessError) await TicketReadinessService.emitBlocked(error.result);
      throw error;
    } finally {
      client.release();
    }
    if (committed) {
      try {
        await require('./QaVerificationService').cancelForTicket(
          ticketId, 'ticket_not_review');
      } catch (error) {
        logger?.debug?.(`QA cancel skipped for ticket ${ticketId}: ${error.message}`);
      }
    }
  }

  async getComments(ticketId, _userId) {
    const ticket = await Ticket.findById(ticketId);
    if (!ticket) throw new NotFoundError('Ticket not found');
    return await Ticket.getComments(ticketId);
  }

  async addComment(ticketId, content, userId) {
    const ticket = await Ticket.findById(ticketId);
    if (!ticket) throw new NotFoundError('Ticket not found');
    if (!content || !content.trim()) throw new ValidationError('Comment content is required');
    return await Ticket.addComment(ticketId, content.trim(), userId);
  }

  async pickUpTicket(ticketId, actor = {}) {
    const normalizedActor = await this.resolveRuntimeActor(actor);
    const { runtimeId } = normalizedActor;
    if (!runtimeId) throw new ValidationError('runtimeId is required');

    // Keep permission checks outside the write transaction so a slow
    // membership/project lookup cannot hold a pool client while the
    // transaction is open.
    const permissionResult = await pool.query(
      'SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL',
      [ticketId]
    );
    if (permissionResult.rows.length === 0) {
      throw new NotFoundError('Ticket not found');
    }
    if (!(await this.canActOnTicketProject(permissionResult.rows[0], normalizedActor))) {
      throw new ForbiddenError('Unauthorized: not a member of this ticket\'s project');
    }

    const client = await pool.connect();
    let committed = false;
    try {
      await client.query('BEGIN');
      const ticketResult = await client.query(
        'SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
        [ticketId]
      );

      if (ticketResult.rows.length === 0) {
        throw new NotFoundError('Ticket not found');
      }

      const ticket = ticketResult.rows[0];

      if (ticket.status !== 'backlog') {
        throw new ValidationError('Only backlog tickets can be picked up');
      }

      if (ticket.assigned_runtime_id) {
        throw new ValidationError('Ticket already assigned to another agent');
      }

      // fg-155: an active ephemeral pool lease reserves the ticket atomically
      // before its worker container exists. A fixed runtime must not steal it;
      // only the lease's own ephemeral runtime may pick it up.
      const poolReservation = await client.query(
        `SELECT pool.runtime_id,
                EXISTS (
                  SELECT 1 FROM work_plans wp
                   WHERE wp.ticket_id = $1
                     AND wp.status IN (
                       'pending_approval', 'approved', 'running', 'integrating'
                     )
                ) AS has_active_work_plan
           FROM (SELECT 1) AS one
           LEFT JOIN LATERAL (
             SELECT runtime_id FROM pool_leases
              WHERE ticket_id = $1
                AND state IN ('queued', 'spawning', 'running')
              LIMIT 1
           ) AS pool ON TRUE`,
        [ticketId]
      );
      if (poolReservation.rows.length > 0
          && poolReservation.rows[0].has_active_work_plan) {
        throw new ConflictError('Ticket is managed by an active work plan');
      }
      if (poolReservation.rows.length > 0
          && poolReservation.rows[0].runtime_id != null
          && String(poolReservation.rows[0].runtime_id) !== String(runtimeId)) {
        throw new ConflictError('Ticket is reserved by an active pool lease');
      }

      await DependencyService.assertReady(ticketId, {
        client,
        lock: true,
        action: 'pickup',
      });

      const readiness = await TicketReadinessService.assertReadyForExecution(ticketId, {
        toStatus: 'in_progress',
        source: 'pickup',
        actor: {
          type: 'agent',
          userId: normalizedActor.operatorId || null,
          agentId: normalizedActor.runtimeId || null,
          role: normalizedActor.role || null,
        },
        db: client,
      });

      const nextPhase = phaseForStatusChange(ticket.phase, 'in_progress');
      const result = await client.query(
        `UPDATE tickets
         SET assigned_runtime_id = $1, locked_at = CURRENT_TIMESTAMP,
             status = 'in_progress', phase = $3
         WHERE id = $2 AND status = 'backlog' AND assigned_runtime_id IS NULL
         RETURNING *`,
        [runtimeId, ticketId, nextPhase]
      );

      if (result.rows.length === 0) {
        throw new ValidationError('Ticket was already picked up by another agent');
      }

      await client.query('COMMIT');
      committed = true;
      if (readiness && readiness.blocked) await TicketReadinessService.emitBlocked(readiness);
      return result.rows[0];
    } catch (error) {
      if (!committed) await client.query('ROLLBACK');
      if (error instanceof ReadinessError) await TicketReadinessService.emitBlocked(error.result);
      throw error;
    } finally {
      client.release();
    }
  }

  async releaseTicket(ticketId, { runtimeId = null, operatorId = null, role = null } = {}) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const ticketResult = await client.query(
        'SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
        [ticketId]
      );

      if (ticketResult.rows.length === 0) {
        throw new NotFoundError('Ticket not found');
      }

      const ticket = ticketResult.rows[0];

      if (!ticket.assigned_runtime_id) {
        throw new ValidationError('Ticket is not assigned to any agent');
      }

      if (runtimeId !== null) {
        if (String(ticket.assigned_runtime_id) !== String(runtimeId)) {
          throw new ForbiddenError('Ticket is assigned to another agent');
        }
      } else {
        if (!operatorId) {
          throw new ForbiddenError('Operator identity required to release a ticket');
        }
        if (!(await this.canActOnTicketProject(ticket, { operatorId, role }))) {
          throw new ForbiddenError('Unauthorized: not a member of this ticket\'s project');
        }
      }

      // The assignment predicate makes the clear conditional on the row still
      // carrying the assignment we just authorized under the row lock, so a
      // racing release/pickup cannot clear a newer claim.
      const nextPhase = phaseForStatusChange(ticket.phase, 'backlog');
      const result = await client.query(
        `UPDATE tickets
         SET assigned_runtime_id = NULL, locked_at = NULL,
             status = 'backlog', phase = $3
         WHERE id = $1
           AND (($2::bigint IS NOT NULL AND assigned_runtime_id = $2)
                OR $2::bigint IS NULL)
         RETURNING *`,
        [ticketId, runtimeId, nextPhase]
      );

      if (result.rows.length === 0) {
        throw new ForbiddenError('Ticket assignment changed');
      }

      await client.query('COMMIT');
      return result.rows[0];
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async validateDependencies(ticketId) {
    return DependencyService.assertReady(ticketId, { action: 'validate_dependencies' });
  }

  async hasCircularDependency(ticketId, newDepIds, allProjectTickets) {
    const adjMap = new Map();
    for (const t of allProjectTickets) {
      adjMap.set(t.id.toString(), (t.dependsOn || []).map(String));
    }
    adjMap.set(String(ticketId), (newDepIds || []).map(String));

    const visited = new Set();
    const recStack = new Set();

    function dfs(id) {
      if (recStack.has(id)) return true;
      if (visited.has(id)) return false;
      visited.add(id);
      recStack.add(id);
      const deps = adjMap.get(id) || [];
      for (const depId of deps) {
        if (dfs(depId)) return true;
      }
      recStack.delete(id);
      return false;
    }

    if (dfs(String(ticketId))) {
      throw new ValidationError('Circular dependency detected');
    }
  }

}

module.exports = new TicketService();
