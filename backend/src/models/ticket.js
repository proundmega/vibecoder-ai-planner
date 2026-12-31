const { pool } = require('../db');
const { ValidationError, ConflictError } = require('../errors/HttpError');
const { phaseForStatusChange } = require('../constants/ticketPhases');

const VALID_TRANSITIONS = {
  backlog: ['in_progress'],
  in_progress: ['review', 'backlog'],
  review: ['done', 'backlog'],
  done: [],
};

class Ticket {
  constructor(data) {
    this.id = data.id;
    this.projectId = data.projectId;
    this.title = data.title;
    this.description = data.description;
    this.status = data.status || 'backlog';
    this.priority = data.priority || 'medium';
    this.assigneeId = data.assigneeId;
    this.assigneeName = data.assigneeName || data.assignee_name || null;
    this.ownerId = data.ownerId;
    this.projectName = data.projectName || data.project_name || null;
    this.planningStatus = data.planning_status || 'not_started';
    this.templateSchema = data.template_schema || null;
    this.phase = data.phase || 'draft';
    this.prUrl = data.pr_url || null;
    this.branchName = data.branchName ?? data.branch_name ?? null;
    this.fixBranch = data.fixBranch ?? data.fix_branch ?? null;
    this.reviewedSha = data.reviewedSha ?? data.reviewed_sha ?? null;
    this.reviewRound = data.reviewRound ?? data.review_round ?? 0;
    this.externalMerge = data.externalMerge === true || data.external_merge === true;
    this.milestoneId = data.milestoneId ?? data.milestone_id ?? null;
    this.estimate = data.estimate ?? null;
    this.dependsOn = data.dependsOn ?? data.depends_on ?? [];
    this.intakeProposalId = data.intakeProposalId ?? data.intake_proposal_id ?? null;
    this.intakeItemIndex = data.intakeItemIndex ?? data.intake_item_index ?? null;
    this.archivedAt = data.archivedAt ?? data.archived_at ?? null;
    this.isBugFix = data.isBugFix !== undefined
      ? data.isBugFix
      : (data.is_bug_fix !== undefined ? data.is_bug_fix : null);
    this.createdAt = data.createdAt;
    this.updatedAt = data.updatedAt;
  }

  static async create(projectId, title, description, priority, ownerId, db = pool, options = {}) {
    const isBugFix = options && options.isBugFix !== undefined ? options.isBugFix : null;
    const result = await db.query(
      `INSERT INTO tickets
       (project_id, title, description, status, priority, owner_id, phase, is_bug_fix)
       VALUES ($1, $2, $3, 'backlog', $4, $5, 'draft', $6)
       RETURNING *`,
      [projectId, title, description, priority || 'medium', ownerId, isBugFix]
    );
    return this.fromRow(result.rows[0]);
  }

  /**
   * fg-175 D4: project reads are authorized in SQL as defense in depth. Only
   * the project owner, an active project member or super_admin can see rows;
   * a missing caller fails closed (no rows).
   */
  static async findByProject(projectId, uid, role = null) {
    const result = await pool.query(
      'SELECT t.*, u.name as assignee_name, p.name as project_name ' +
      'FROM tickets t ' +
      'LEFT JOIN users u ON t.assignee_id = u.id ' +
      'JOIN projects p ON t.project_id = p.id ' +
      'WHERE t.project_id = $1 AND t.deleted_at IS NULL AND t.archived_at IS NULL ' +
      'AND ($3::text = \'super_admin\' ' +
      '     OR p.owner_id::text = $2::text ' +
      '     OR EXISTS (SELECT 1 FROM project_memberships pm ' +
      '                 WHERE pm.project_id = t.project_id ' +
      '                   AND pm.user_id::text = $2::text)) ' +
      'ORDER BY t.created_at DESC',
      [projectId, uid ?? null, role ?? null]
    );
    return result.rows.map(r => this.fromRow(r));
  }

  static async findArchivedByProject(projectId, uid, role = null) {
    const result = await pool.query(
      'SELECT t.*, u.name as assignee_name, p.name as project_name ' +
      'FROM tickets t ' +
      'LEFT JOIN users u ON t.assignee_id = u.id ' +
      'JOIN projects p ON t.project_id = p.id ' +
      'WHERE t.project_id = $1 AND t.deleted_at IS NULL AND t.archived_at IS NOT NULL ' +
      'AND ($3::text = \'super_admin\' ' +
      '     OR p.owner_id::text = $2::text ' +
      '     OR EXISTS (SELECT 1 FROM project_memberships pm ' +
      '                 WHERE pm.project_id = t.project_id ' +
      '                   AND pm.user_id::text = $2::text)) ' +
      'ORDER BY t.archived_at DESC, t.created_at DESC',
      [projectId, uid ?? null, role ?? null]
    );
    return result.rows.map(r => this.fromRow(r));
  }

  /**
   * fg-175 D4: dependency graph for an authorized ticket write.
   * TicketService.update first authorizes the actor with canActOnTicketProject
   * (ticket owner, project owner/member, project_admin or super_admin). The
   * read predicate would hide rows from a permitted non-member (project_admin
   * or a ticket owner without membership) and bypass cycle detection, so this
   * explicit query mirrors the write policy.
   */
  static async findByProjectForDependencyGraph(projectId, uid, role = null) {
    const result = await pool.query(
      'SELECT t.* FROM tickets t ' +
      'JOIN projects p ON t.project_id = p.id ' +
      'WHERE t.project_id = $1 AND t.deleted_at IS NULL AND t.archived_at IS NULL ' +
      'AND ($3::text IN (\'super_admin\', \'project_admin\') ' +
      '     OR p.owner_id::text = $2::text ' +
      '     OR EXISTS (SELECT 1 FROM project_memberships pm ' +
      '                 WHERE pm.project_id = t.project_id ' +
      '                   AND pm.user_id::text = $2::text) ' +
      '     OR EXISTS (SELECT 1 FROM tickets own ' +
      '                 WHERE own.project_id = t.project_id ' +
      '                   AND own.deleted_at IS NULL ' +
      '                   AND own.owner_id::text = $2::text)) ' +
      'ORDER BY t.created_at DESC',
      [projectId, uid ?? null, role ?? null]
    );
    return result.rows.map(r => this.fromRow(r));
  }

  static async findByStatus(projectId, status, phase = null, uid = null, role = null) {
    // fg-138: the reviewer lists `status=review&phase=review` so a ticket
    // waiting in human_approval (which also maps to status=review) is never
    // claimed by an automated review cycle.
    // fg-175 D4: same owner/active-member/super_admin SQL predicate as the
    // other project ticket reads; a missing caller fails closed.
    const result = await pool.query(
      `SELECT t.* FROM tickets t
        JOIN projects p ON t.project_id = p.id
        WHERE t.project_id = $1
          AND t.status = $2
          AND t.deleted_at IS NULL
          AND t.archived_at IS NULL
          AND ($3::text IS NULL OR t.phase = $3)
          AND ($5::text = 'super_admin'
               OR p.owner_id::text = $4::text
               OR EXISTS (SELECT 1 FROM project_memberships pm
                           WHERE pm.project_id = t.project_id
                             AND pm.user_id::text = $4::text))
        ORDER BY t.created_at`,
      [projectId, status, phase || null, uid ?? null, role ?? null]
    );
    return result.rows.map(r => this.fromRow(r));
  }

  /**
   * Trusted internal scheduler queue read (no user principal). Kept explicit
   * so the general findByStatus query stays fail-closed on a missing caller.
   */
  static async findByStatusForScheduler(projectId, status, phase = null) {
    const result = await pool.query(
      `SELECT * FROM tickets
        WHERE project_id = $1
          AND status = $2
          AND deleted_at IS NULL
          AND archived_at IS NULL
          AND ($3::text IS NULL OR phase = $3)
        ORDER BY created_at`,
      [projectId, status, phase || null]
    );
    return result.rows.map(r => this.fromRow(r));
  }

  static async findById(id, db = pool) {
    const result = await db.query(
      'SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL', [id]);
    return result.rows.length > 0 ? this.fromRow(result.rows[0]) : null;
  }

  static fromRow(row) {
    return new Ticket({
      id: row.id,
      projectId: row.project_id,
      title: row.title,
      description: row.description,
      status: row.status,
      priority: row.priority,
      assigneeId: row.assignee_id,
      assigneeName: row.assignee_name,
      ownerId: row.owner_id,
      projectName: row.project_name,
      planning_status: row.planning_status,
      template_schema: row.template_schema,
      phase: row.phase,
      pr_url: row.pr_url,
      branch_name: row.branch_name,
      fix_branch: row.fix_branch,
      reviewed_sha: row.reviewed_sha,
      reviewedSha: row.reviewed_sha,
      review_round: row.review_round,
      externalMerge: row.external_merge === true,
      milestoneId: row.milestone_id,
      estimate: row.estimate,
      dependsOn: row.depends_on,
      intake_proposal_id: row.intake_proposal_id,
      intake_item_index: row.intake_item_index,
      archived_at: row.archived_at,
      archivedAt: row.archived_at,
      is_bug_fix: row.is_bug_fix,
      isBugFix: row.is_bug_fix,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }

  static async update(id, { title, description, status, priority, assigneeId, prUrl, milestoneId, estimate, dependsOn, isBugFix }, db = pool) {
    // Fetch current ticket to validate transitions
    const current = await Ticket.findById(id, db);
    if (current?.archivedAt) {
      throw new ConflictError('Archived tickets must be restored before editing');
    }
    if (current && status && status !== current.status) {
      const allowed = VALID_TRANSITIONS[current.status] || [];
      if (!allowed.includes(status)) {
        throw new ValidationError(`Invalid status transition from ${current.status} to ${status}`);
      }
    }
    const nextPhase = status !== undefined
      ? phaseForStatusChange(current?.phase, status)
      : undefined;
    const phaseChanges = status !== undefined && current
      ? nextPhase !== (current.phase || 'draft')
      : status !== undefined;

    // Build dynamic SET clause — only include fields that are not undefined
    // This allows passing null to actually clear a field (COALESCE would preserve existing value)
    const sets = [];
    const vals = [];
    let idx = 1;

    if (title !== undefined) {
      sets.push(`title = $${idx}`);
      vals.push(title);
      idx++;
    }
    if (description !== undefined) {
      sets.push(`description = $${idx}`);
      vals.push(description);
      idx++;
    }
    if (status !== undefined) {
      sets.push(`status = $${idx}`);
      vals.push(status);
      idx++;
    }
    if (phaseChanges) {
      sets.push(`phase = $${idx}`);
      vals.push(nextPhase);
      idx++;
    }
    if (priority !== undefined) {
      sets.push(`priority = $${idx}`);
      vals.push(priority);
      idx++;
    }
    if (assigneeId !== undefined) {
      sets.push(`assignee_id = $${idx}`);
      vals.push(assigneeId);
      idx++;
    }
    if (prUrl !== undefined) {
      sets.push(`pr_url = $${idx}`);
      vals.push(prUrl);
      idx++;
    }
    if (milestoneId !== undefined) {
      sets.push(`milestone_id = $${idx}`);
      vals.push(milestoneId);
      idx++;
    }
    if (estimate !== undefined) {
      sets.push(`estimate = $${idx}`);
      vals.push(estimate);
      idx++;
    }
    if (dependsOn !== undefined) {
      sets.push(`depends_on = $${idx}`);
      vals.push(dependsOn);
      idx++;
    }
    if (isBugFix !== undefined) {
      sets.push(`is_bug_fix = $${idx}`);
      vals.push(isBugFix);
      idx++;
    }

    sets.push(`updated_at = NOW()`);
    vals.push(id);

    const query = `UPDATE tickets SET ${sets.join(', ')} WHERE id = $${idx} AND archived_at IS NULL RETURNING *`;
    const result = await db.query(query, vals);
    return result.rows.length > 0 ? this.fromRow(result.rows[0]) : null;
  }

  static async delete(id, db = pool) {
    // The in-progress/done guards are part of the UPDATE predicate so a
    // concurrent transition cannot race a read-then-write delete: PostgreSQL
    // re-evaluates the predicate against the locked row (or this sees the row
    // already gone) and the delete affects zero rows instead. Completed tickets
    // must be archived so they remain recoverable.
    const result = await db.query(
      `UPDATE tickets
          SET deleted_at = NOW(), status = 'done', phase = 'done'
        WHERE id = $1
          AND deleted_at IS NULL
          AND status <> 'in_progress'
          AND status <> 'done'
        RETURNING id`,
      [id]
    );
    return result.rows.length > 0;
  }

  static async archive(id, db = pool) {
    const result = await db.query(
      `UPDATE tickets
          SET archived_at = NOW(), updated_at = NOW()
        WHERE id = $1
          AND deleted_at IS NULL
          AND archived_at IS NULL
          AND status = 'done'
        RETURNING id`,
      [id]
    );
    return result.rows.length > 0;
  }

  static async restore(id, db = pool) {
    const result = await db.query(
      `UPDATE tickets
          SET archived_at = NULL, updated_at = NOW()
        WHERE id = $1
          AND deleted_at IS NULL
          AND archived_at IS NOT NULL
        RETURNING id`,
      [id]
    );
    return result.rows.length > 0;
  }

  static async updateStatus(id, status, _userId, db = pool) {
    const current = await Ticket.findById(id, db);
    if (!current) throw new Error('Ticket not found');
    if (current.archivedAt) {
      throw new ConflictError('Archived tickets must be restored before changing status');
    }

    const allowed = VALID_TRANSITIONS[current.status] || [];
    if (!allowed.includes(status)) {
      throw new ValidationError(`Invalid status transition from ${current.status} to ${status}`);
    }

    const phase = phaseForStatusChange(current.phase, status);
    await db.query(
      'UPDATE tickets SET status = $1, phase = $2, updated_at = NOW() WHERE id = $3 AND archived_at IS NULL',
      [status, phase, id]
    );
  }

  static async getComments(ticketId) {
    const result = await pool.query(
      `SELECT tc.*, u.name as user_email
       FROM ticket_comments tc
       LEFT JOIN users u ON tc.user_id = u.id
       WHERE tc.ticket_id = $1
       ORDER BY tc.created_at ASC`,
      [ticketId]
    );
    return result.rows;
  }

  static async addComment(ticketId, content, userId) {
    const result = await pool.query(
      `INSERT INTO ticket_comments (ticket_id, user_id, content)
       VALUES ($1, $2, $3)
       RETURNING *`,
      [ticketId, userId, content]
    );
    return result.rows[0];
  }
}

module.exports = Ticket;
