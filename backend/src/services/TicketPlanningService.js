
const { pool } = require('../db');
const { parseJsonValue } = require('../utils/jsonValue');
const Ticket = require('../models/ticket');
const TemplateService = require('./TemplateService');
const TicketReadinessService = require('./TicketReadinessService');
const logger = require('../utils/logger');
const {
  NotFoundError,
  ValidationError,
  PlanningStatusError,
  DataIntegrityError,
  ConflictError,
} = require('../errors/HttpError');

class TicketPlanningService {
  async list(ticketId, _userId) {
    const result = await pool.query(
      `SELECT tp.*, u.name as created_by_name, t.title as ticket_title,
              tp.last_tokens_in, tp.last_tokens_out, tp.last_cost_usd,
              tp.last_duration_ms, tp.last_provider_type, tp.last_model,
              tp.last_planning_stage, tp.last_ai_call_at
       FROM ticket_planning tp
       LEFT JOIN users u ON tp.created_by = u.id
       JOIN tickets t ON tp.ticket_id = t.id
       WHERE tp.ticket_id = $1
       ORDER BY tp.file_key ASC, tp.version DESC`,
      [ticketId]
    );
    const latestFiles = {};
    for (const row of result.rows) {
      const key = row.file_key;
      if (!latestFiles[key] || row.version > latestFiles[key].version) {
        latestFiles[key] = row;
      }
    }
    return Object.values(latestFiles).map(f => ({
      key: f.file_key,
      content: f.content,
      version: f.version,
      updated_at: f.updated_at,
      created_by_name: f.created_by_name || null,
      ticket_title: f.ticket_title || null,
      last_tokens_in: f.last_tokens_in || 0,
      last_tokens_out: f.last_tokens_out || 0,
      last_cost_usd: parseFloat(f.last_cost_usd || 0),
      last_duration_ms: f.last_duration_ms || 0,
      last_provider_type: f.last_provider_type || null,
      last_model: f.last_model || null,
      last_planning_stage: f.last_planning_stage || null,
      last_ai_call_at: f.last_ai_call_at || null,
    }));
  }

  async get(ticketId, fileKey, _userId) {
    const result = await pool.query(
      `SELECT tp.*, u.name as created_by_name, t.title as ticket_title,
              tp.last_tokens_in, tp.last_tokens_out, tp.last_cost_usd,
              tp.last_duration_ms, tp.last_provider_type, tp.last_model,
              tp.last_planning_stage, tp.last_ai_call_at
       FROM ticket_planning tp
       LEFT JOIN users u ON tp.created_by = u.id
       JOIN tickets t ON tp.ticket_id = t.id
       WHERE tp.ticket_id = $1 AND tp.file_key = $2
       ORDER BY tp.version DESC
       LIMIT 1`,
      [ticketId, fileKey]
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      key: row.file_key,
      content: row.content,
      version: row.version,
      updated_at: row.updated_at,
      created_by_name: row.created_by_name || null,
      ticket_title: row.ticket_title || null,
      last_tokens_in: row.last_tokens_in || 0,
      last_tokens_out: row.last_tokens_out || 0,
      last_cost_usd: parseFloat(row.last_cost_usd || 0),
      last_duration_ms: row.last_duration_ms || 0,
      last_provider_type: row.last_provider_type || null,
      last_model: row.last_model || null,
      last_planning_stage: row.last_planning_stage || null,
      last_ai_call_at: row.last_ai_call_at || null,
    };
  }

  async upsertWithClient(client, ticketId, fileKey, content, userId) {
    // Serialize version allocation with every other planning write for this
    // ticket (including drafts with no existing ticket_planning row). The
    // ticket row is a stable lock target shared by draft apply and manual save.
    const ticketLock = await client.query(
      'SELECT id FROM tickets WHERE id = $1 FOR UPDATE',
      [ticketId]
    );
    if (ticketLock && Array.isArray(ticketLock.rows) && ticketLock.rows.length === 0) {
      throw new NotFoundError('Ticket not found');
    }

    const latestResult = await client.query(
      `SELECT version FROM ticket_planning
       WHERE ticket_id = $1 AND file_key = $2
       ORDER BY version DESC LIMIT 1`,
      [ticketId, fileKey]
    );

    const newVersion = latestResult.rows.length > 0
      ? latestResult.rows[0].version + 1
      : 1;

    const inserted = await client.query(
      `INSERT INTO ticket_planning (ticket_id, file_key, content, version, created_by, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (ticket_id, file_key, version) DO NOTHING
       RETURNING version`,
      [ticketId, fileKey, content, newVersion, userId]
    );
    if (!inserted || inserted.rowCount === 0 || !Array.isArray(inserted.rows)
        || inserted.rows.length === 0) {
      // A no-op ON CONFLICT insert must never be reported as a saved version.
      const error = new ConflictError('Planning file version conflict; reload and retry');
      error.code = 'PLANNING_VERSION_CONFLICT';
      throw error;
    }

    // `completed` is sticky: editing a planning file after approval must not
    // silently reopen planning. The readiness refresh below decides whether
    // the approval survives or is invalidated.
    await client.query(
      `UPDATE tickets
          SET planning_status = CASE
                WHEN planning_status = 'completed' THEN planning_status
                ELSE 'in_progress'
              END,
              updated_at = NOW()
        WHERE id = $1`,
      [ticketId]
    );

    return Number(inserted.rows[0]?.version ?? newVersion);
  }

  async upsert(ticketId, fileKey, content, userId) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await this.upsertWithClient(client, ticketId, fileKey, content, userId);
      await client.query('COMMIT');
      await TicketReadinessService.refreshReadyState(ticketId, { type: 'user', userId });

      return await this.get(ticketId, fileKey, userId);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async applyTemplate(ticketId, templateName, userId, role = 'member', options = {}) {
    const externalClient = options.client || null;
    const ticket = externalClient
      ? await Ticket.findById(ticketId, externalClient)
      : await Ticket.findById(ticketId);
    if (!ticket) throw new NotFoundError('Ticket not found');

    const client = externalClient || await pool.connect();
    const ownsTransaction = !externalClient;
    try {
      if (ownsTransaction) await client.query('BEGIN');

      let templateFiles;
      let getContent;

      if (templateName === 'architecture') {
        templateFiles = TemplateService.getArchitectTemplate();
        getContent = TemplateService.getArchitectTemplateContent;
      } else if (templateName === 'technical') {
        templateFiles = TemplateService.getTechnicalTemplate();
        getContent = TemplateService.getTechnicalTemplateContent;
      } else if (templateName === 'simple') {
        templateFiles = TemplateService.getSimpleTemplate();
        getContent = TemplateService.getSimpleTemplateContent;
      } else if (templateName === 'specification') {
        templateFiles = TemplateService.getSpecificationTemplate();
        getContent = TemplateService.getSpecificationTemplateContent;
      } else {
        templateFiles = externalClient
          ? await this._getCustomTemplate(ticketId, templateName, client)
          : await this._getCustomTemplate(ticketId, templateName);
        getContent = (key) => {
          const fileDef = templateFiles.find(f => f.key === key);
          return fileDef?.content || '';
        };
      }

      for (const fileDef of templateFiles) {
        const content = getContent(fileDef.key);

        // Re-applying a template (at creation, via the route, or when retrying
        // a rejected plan) must advance the file version instead of colliding
        // with uq_ticket_planning(ticket_id, file_key, version).
        await client.query(
          `INSERT INTO ticket_planning (ticket_id, file_key, content, version, created_by)
           VALUES (
             $1::bigint, $2::varchar(100), $3::text,
             COALESCE((
               SELECT MAX(version) FROM ticket_planning
                WHERE ticket_id = $1::bigint AND file_key = $2::varchar(100)
             ), 0) + 1,
             $4::bigint
           )
           ON CONFLICT (ticket_id, file_key, version) DO UPDATE
             SET content = EXCLUDED.content,
                 created_by = EXCLUDED.created_by,
                 updated_at = NOW()`,
          [ticketId, fileDef.key, content, userId]
        );
      }

      await client.query(
        `UPDATE tickets
            SET planning_status = CASE
                  WHEN planning_status = 'completed' THEN planning_status
                  ELSE 'template_selected'
                END,
                template_schema = $1,
                updated_at = NOW()
          WHERE id = $2`,
        [templateName, ticketId]
      );

      if (ownsTransaction) await client.query('COMMIT');

      if (!ownsTransaction) return templateFiles;

      const fileContents = {};
      for (const fileDef of templateFiles) fileContents[fileDef.key] = getContent(fileDef.key);
      // Seeding is best-effort: applying a template is authorized by the
      // route (JWT or planner grant), and a member-scoped criteria seed must
      // not turn a successful template write into a partial failure. Explicit
      // criteria writes still enforce project membership.
      try {
        await TicketReadinessService.seedCriteriaFromPlanning(ticketId, fileContents, {
          type: 'user',
          userId,
          role,
        });
      } catch (error) {
        // Best-effort by design: the template files are already committed, so
        // any seed failure is logged and skipped rather than returned as a
        // post-write error. Explicit criteria writes remain strict.
        logger.warn(
          `[readiness] skipped criteria seed for ticket ${ticketId}: ${error.message}`
        );
      }
      await TicketReadinessService.refreshReadyState(ticketId, { type: 'user', userId, role });
      return templateFiles;
    } catch (error) {
      if (ownsTransaction) await client.query('ROLLBACK');
      throw error;
    } finally {
      if (ownsTransaction) client.release();
    }
  }

  async updateStatus(ticketId, status, _userId) {
    const validStatuses = ['not_started', 'template_selected', 'in_progress'];
    if (status === 'completed') {
      throw new PlanningStatusError(
        'PLANNING_STATUS_FORBIDDEN',
        'Planning status "completed" is set by Approve plan, not by a direct update'
      );
    }
    if (!validStatuses.includes(status)) {
      throw new ValidationError(
        `Invalid planning status: ${status}. Must be one of: ${validStatuses.join(', ')}`
      );
    }

    // Conditional update closes the read-then-write race with approvePlan:
    // a concurrent approval makes this row invisible and returns
    // REPLAN_REQUIRED instead of overwriting `completed`.
    const updated = await pool.query(
      `UPDATE tickets
          SET planning_status = $1, updated_at = NOW()
        WHERE id = $2
          AND deleted_at IS NULL
          AND planning_status <> 'completed'
        RETURNING id`,
      [status, ticketId]
    );
    if (updated.rows.length > 0) return;

    const current = await pool.query(
      'SELECT planning_status FROM tickets WHERE id = $1 AND deleted_at IS NULL',
      [ticketId]
    );
    if (current.rows.length === 0) throw new NotFoundError('Ticket not found');
    if (current.rows[0].planning_status === 'completed') {
      throw new PlanningStatusError(
        'REPLAN_REQUIRED',
        'The plan is approved. Call replan before changing the planning status.'
      );
    }
    throw new PlanningStatusError(
      'PLANNING_STATUS_FORBIDDEN',
      'Planning status could not be updated; retry the request.'
    );
  }

  async getPlanningForTicket(ticket, userId) {
    const files = await this.list(ticket.id, userId);

    const latestFiles = {};
    for (const file of files) {
      if (!latestFiles[file.key] || file.version > latestFiles[file.key].version) {
        latestFiles[file.key] = file;
      }
    }

    return {
      status: ticket.planningStatus || 'not_started',
      templateSchema: ticket.templateSchema || null,
      files: Object.values(latestFiles).map(f => ({
        fileKey: f.key,
        content: f.content,
        version: f.version,
        updatedAt: f.updated_at,
        createdBy: f.created_by_name || null,
        last_tokens_in: f.last_tokens_in || 0,
        last_tokens_out: f.last_tokens_out || 0,
        last_cost_usd: f.last_cost_usd || 0,
        last_duration_ms: f.last_duration_ms || 0,
        last_provider_type: f.last_provider_type || null,
        last_model: f.last_model || null,
        last_planning_stage: f.last_planning_stage || null,
        last_ai_call_at: f.last_ai_call_at || null,
      })),
    };
  }

  async _getCustomTemplate(ticketId, templateName, db = pool) {
    
    const ticket = db === pool
      ? await Ticket.findById(ticketId)
      : await Ticket.findById(ticketId, db);
    if (!ticket) throw new Error('Ticket not found');

    const result = await db.query(
      'SELECT * FROM project_templates WHERE project_id = $1 AND name = $2',
      [ticket.projectId, templateName]
    );

    if (result.rows.length === 0) {
      throw new NotFoundError(`Custom template not found: ${templateName}`);
    }

    const fileDefinitions = parseJsonValue(result.rows[0].file_definitions, null);
    if (!Array.isArray(fileDefinitions)) {
      throw new DataIntegrityError(
        `Custom template ${templateName} has invalid file_definitions; expected an array`
      );
    }
    return fileDefinitions;
  }
}

module.exports = new TicketPlanningService();
