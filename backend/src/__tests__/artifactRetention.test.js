const {
  ArtifactRetentionService,
  resolveAttachmentFilePath,
  ARTIFACT_CLASSES,
  resolveIntervalMs,
  resolveBatchSize,
  resolveMaxBatches,
  resolveMaxProjects,
} = require('../services/ArtifactRetentionService');

const NOW = new Date('2026-12-30T12:00:00.000Z');
const CUTOFF = new Date(NOW.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();

function createDb(overrides = {}) {
  const calls = [];
  const db = {
    query: jest.fn(async (sql, params = []) => {
      calls.push({ sql, params });
      if (typeof overrides === 'function') return overrides(sql, params, calls);
      for (const [needle, handler] of Object.entries(overrides)) {
        if (sql.includes(needle)) {
          return typeof handler === 'function' ? handler(sql, params, calls) : handler;
        }
      }
      return { rows: [], rowCount: 0 };
    }),
    calls,
  };
  return db;
}

function fakeFs({ stats = {}, unlinkError = {} } = {}) {
  return {
    lstatSync: jest.fn((filePath) => {
      if (Object.prototype.hasOwnProperty.call(stats, filePath)) return stats[filePath];
      return { isSymbolicLink: () => false };
    }),
    unlinkSync: jest.fn((filePath) => {
      if (unlinkError[filePath]) throw unlinkError[filePath];
    }),
  };
}

const silentLog = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

describe('ArtifactRetentionService (fg-167 FR1/FR2/FR3/FR5/NFR1/NFR2/NFR3)', () => {
  afterEach(() => {
    jest.useRealTimers();
    for (const key of [
      'ARTIFACT_RETENTION_INTERVAL_SECONDS',
      'ARTIFACT_RETENTION_BATCH_SIZE',
      'ARTIFACT_RETENTION_MAX_BATCHES',
      'ARTIFACT_RETENTION_MAX_PROJECTS',
    ]) {
      delete process.env[key];
    }
  });

  describe('configuration bounds', () => {
    it('FR2/NFR2 resolves safe defaults and clamps invalid env values', () => {
      expect(resolveIntervalMs()).toBe(21600 * 1000);
      expect(resolveBatchSize()).toBe(500);
      expect(resolveMaxBatches()).toBe(20);
      expect(resolveMaxProjects()).toBe(100);

      process.env.ARTIFACT_RETENTION_INTERVAL_SECONDS = '0';
      expect(resolveIntervalMs()).toBe(0);
      process.env.ARTIFACT_RETENTION_INTERVAL_SECONDS = '10';
      expect(resolveIntervalMs()).toBe(60 * 1000);
      process.env.ARTIFACT_RETENTION_INTERVAL_SECONDS = '99999999';
      expect(resolveIntervalMs()).toBe(7 * 24 * 60 * 60 * 1000);

      process.env.ARTIFACT_RETENTION_BATCH_SIZE = '0';
      expect(resolveBatchSize()).toBe(1);
      process.env.ARTIFACT_RETENTION_BATCH_SIZE = '5000';
      expect(resolveBatchSize()).toBe(1000);
      process.env.ARTIFACT_RETENTION_MAX_BATCHES = '0';
      expect(resolveMaxBatches()).toBe(1);
      process.env.ARTIFACT_RETENTION_MAX_BATCHES = '999';
      expect(resolveMaxBatches()).toBe(100);
      process.env.ARTIFACT_RETENTION_MAX_PROJECTS = '0';
      expect(resolveMaxProjects()).toBe(1);
      process.env.ARTIFACT_RETENTION_MAX_PROJECTS = '99999';
      expect(resolveMaxProjects()).toBe(1000);
    });
  });

  describe('attachment path containment', () => {
    it('FR3 resolves inside uploads/tickets/<ticketId> and rejects traversal', () => {
      expect(resolveAttachmentFilePath('/uploads/tickets', 12, '/uploads/tickets/12/old.txt'))
        .toBe('/uploads/tickets/12/old.txt');
      expect(resolveAttachmentFilePath('/uploads/tickets', '12', 'nested/old.txt'))
        .toBe('/uploads/tickets/12/old.txt');
      expect(() => resolveAttachmentFilePath('/uploads/tickets', 12, '../../etc/passwd'))
        .toThrow(/traversal/);
      expect(() => resolveAttachmentFilePath('/uploads/tickets', 12, '..\\..\\etc\\passwd'))
        .toThrow(/traversal/);
      expect(() => resolveAttachmentFilePath('/uploads/tickets', 'abc', 'x.txt'))
        .toThrow(/invalid ticket id/);
      expect(() => resolveAttachmentFilePath('/uploads/tickets', 12, '')).toThrow(/missing/);
      // An absolute path outside the upload root is reduced to its basename
      // inside the ticket directory, never used as-is.
      expect(resolveAttachmentFilePath('/uploads/tickets', 12, '/etc/passwd'))
        .toBe('/uploads/tickets/12/passwd');
    });
  });

  describe('cleanup eligibility and bounds', () => {
    it('FR1/FR2/NFR2 skips projects without an explicit enabled policy', async () => {
      const db = createDb({
        'FROM harness_privacy_policies': { rows: [] },
      });
      const service = new ArtifactRetentionService({ db, log: silentLog });

      const result = await service.runOnce({ now: NOW });

      expect(result.projectsProcessed).toBe(0);
      expect(db.calls).toHaveLength(1);
      expect(db.calls[0].sql).toContain('artifact_retention_enabled = TRUE');
      expect(db.calls[0].sql).toContain('artifact_retention_days BETWEEN 1 AND 3650');
      expect(db.calls[0].sql).not.toContain('project_id = $2');
    });

    it('FR2 batches and caps work per project/class with project-scoped parameters', async () => {
      let qaCalls = 0;
      const db = createDb({
        'FROM harness_privacy_policies': {
          rows: [{ project_id: 7, artifact_retention_days: 30 }],
        },
        'UPDATE qa_verifications': () => {
          qaCalls += 1;
          return qaCalls === 1
            ? { rowCount: 2, rows: [{ id: 'q1' }, { id: 'q2' }] }
            : { rowCount: 1, rows: [{ id: 'q3' }] };
        },
      });
      const service = new ArtifactRetentionService({ db, log: silentLog });

      const result = await service.runOnce({
        now: NOW,
        batchSize: 2,
        maxBatches: 10,
      });

      expect(result.projectsProcessed).toBe(1);
      expect(result.deleted.qaEvidence).toBe(3);
      expect(result.capped).toBe(false);
      const qaQueries = db.calls.filter((call) => call.sql.includes('UPDATE qa_verifications'));
      expect(qaQueries).toHaveLength(2);
      expect(qaQueries[0].params).toEqual([7, CUTOFF, 2]);
      expect(qaQueries[0].sql).toContain('project_id = $1');
      expect(qaQueries[0].sql).toContain("status IN ('completed', 'failed', 'cancelled')");
      const audit = db.calls.find((call) => call.sql.includes('INSERT INTO harness_events'));
      expect(audit).toBeTruthy();
      expect(audit.params[2]).toBe(7);
      const payload = JSON.parse(audit.params[3]);
      expect(payload).toMatchObject({
        action: 'artifact_retention_cleanup',
        retentionDays: 30,
        cutoff: CUTOFF,
        deleted: expect.objectContaining({ qaEvidence: 3 }),
        capped: false,
      });
    });

    it('FR2 stops at the batch cap and flags capped work', async () => {
      const db = createDb({
        'FROM harness_privacy_policies': {
          rows: [{ project_id: 7, artifact_retention_days: 30 }],
        },
        'DELETE FROM eval_runs': { rowCount: 1, rows: [{ id: 'e1' }] },
      });
      const service = new ArtifactRetentionService({ db, log: silentLog });

      const result = await service.runOnce({
        now: NOW,
        batchSize: 1,
        maxBatches: 2,
      });

      expect(result.deleted.evalReports).toBe(2);
      expect(result.capped).toBe(true);
      const evalQueries = db.calls.filter((call) => call.sql.includes('DELETE FROM eval_runs'));
      expect(evalQueries).toHaveLength(2);
      expect(evalQueries[0].params).toEqual([7, CUTOFF, 1]);
    });

    it('FR2 rotates project selection across passes and audits cap truncation', async () => {
      const policies = [1, 2, 3].map((projectId) => ({
        project_id: projectId,
        artifact_retention_days: 30,
      }));
      const processed = [];
      const db = createDb((sql, params) => {
        if (sql.includes('FROM harness_privacy_policies')) {
          if (sql.includes('AND project_id > $1')) {
            const cursor = Number(params[0]);
            const limit = Number(params[1]);
            return {
              rows: policies.filter((row) => row.project_id > cursor).slice(0, limit),
            };
          }
          const limit = Number(params[0]);
          return { rows: policies.slice(0, limit) };
        }
        if (sql.includes('INSERT INTO harness_events')) return { rows: [] };
        return { rows: [], rowCount: 0 };
      });
      const service = new ArtifactRetentionService({ db, log: silentLog });
      const originalCleanupProject = service.cleanupProject.bind(service);
      service.cleanupProject = async (args) => {
        processed.push(Number(args.projectId));
        return originalCleanupProject(args);
      };

      const first = await service.runOnce({ now: NOW, maxProjects: 2 });
      expect(first.projects.map((row) => row.projectId)).toEqual([1, 2]);
      expect(first.projectsTruncated).toBe(true);
      expect(first.maxProjects).toBe(2);
      expect(first.nextProjectCursor).toBe(2);
      expect(first.truncationAuditFailed).toBe(false);
      const firstTruncationAudit = db.calls
        .filter((call) => call.sql.includes('INSERT INTO harness_events'))
        .map((call) => JSON.parse(call.params[3]))
        .find((payload) => payload.action === 'artifact_retention_projects_truncated');
      expect(firstTruncationAudit).toMatchObject({
        action: 'artifact_retention_projects_truncated',
        maxProjects: 2,
        projectsProcessed: 2,
        nextProjectCursor: 2,
      });

      const second = await service.runOnce({ now: NOW, maxProjects: 2 });
      expect(second.projects.map((row) => row.projectId)).toEqual([3]);
      expect(second.projectsTruncated).toBe(false);
      expect(second.nextProjectCursor).toBeNull();

      const third = await service.runOnce({ now: NOW, maxProjects: 2 });
      expect(third.projects.map((row) => row.projectId)).toEqual([1, 2]);
      expect(third.projectsTruncated).toBe(true);
      expect(third.nextProjectCursor).toBe(2);
      expect(new Set(processed)).toEqual(new Set([1, 2, 3]));
      expect(processed).toEqual([1, 2, 3, 1, 2]);
      const cursorQuery = db.calls.find((call) => call.sql.includes('AND project_id > $1'));
      expect(cursorQuery.params).toEqual([2, 3]);
    });

    it('FR1 processes only the requested project when projectId is supplied', async () => {
      const db = createDb({
        'FROM harness_privacy_policies': {
          rows: [{ project_id: 9, artifact_retention_days: 5 }],
        },
      });
      const service = new ArtifactRetentionService({ db, log: silentLog });

      await service.runOnce({ now: NOW, projectId: 9 });

      expect(db.calls[0].params).toEqual([9]);
      expect(db.calls[0].sql).toContain('WHERE project_id = $1');
      const audit = db.calls.find((call) => call.sql.includes('INSERT INTO harness_events'));
      expect(audit).toBeUndefined();
    });

    it('NFR1 fails closed when the policy query fails', async () => {
      const db = createDb(() => {
        throw new Error('policy store unavailable');
      });
      const service = new ArtifactRetentionService({ db, log: silentLog });
      await expect(service.runOnce({ now: NOW })).rejects.toThrow('policy store unavailable');
      expect(db.calls).toHaveLength(1);
    });

    it('NFR1 isolates a class error from other classes and still audits counts', async () => {
      const db = createDb({
        'FROM harness_privacy_policies': {
          rows: [{ project_id: 7, artifact_retention_days: 30 }],
        },
        'DELETE FROM eval_runs': () => {
          throw new Error('eval table unavailable');
        },
        'UPDATE repo_profile_validations': { rowCount: 1, rows: [{ id: 'rp1' }] },
      });
      const service = new ArtifactRetentionService({ db, log: silentLog });

      const result = await service.runOnce({ now: NOW });

      expect(result.projectsProcessed).toBe(1);
      expect(result.projects[0].deleted.repoProfileValidationResults).toBe(1);
      expect(result.projects[0].failures.evalReports).toBe(1);
      expect(result.failures.evalReports).toBe(1);
      const audit = db.calls.find((call) => call.sql.includes('INSERT INTO harness_events'));
      expect(JSON.parse(audit.params[3]).failures.evalReports).toBe(1);
    });
  });

  describe('attachment file deletion and partial failures', () => {
    it('FR3/FR5 deletes eligible attachments with files, rejects unsafe paths/symlinks and audits counts only', async () => {
      const uploadDir = '/uploads/tickets';
      const good = '/uploads/tickets/10/good.txt';
      const symlink = '/uploads/tickets/10/sym.txt';
      const fail = '/uploads/tickets/10/fail.txt';
      let attachmentSelectDone = false;
      const db = createDb((sql, params) => {
        if (sql.includes('FROM harness_privacy_policies')) {
          return { rows: [{ project_id: 7, artifact_retention_days: 30 }] };
        }
        if (sql.includes('SELECT ta.id, ta.ticket_id, ta.stored_path')) {
          if (attachmentSelectDone) return { rows: [] };
          attachmentSelectDone = true;
          return {
            rows: [
              { id: 1, ticket_id: 10, stored_path: good },
              { id: 2, ticket_id: 10, stored_path: '../../etc/passwd' },
              { id: 3, ticket_id: 10, stored_path: symlink },
              { id: 4, ticket_id: 10, stored_path: fail },
            ],
          };
        }
        if (sql.includes('DELETE FROM ticket_attachments')) {
          return { rowCount: params[0] === 1 ? 1 : 0, rows: params[0] === 1 ? [{ id: 1 }] : [] };
        }
        if (sql.includes('INSERT INTO harness_events')) {
          return { rows: [] };
        }
        return { rows: [], rowCount: 0 };
      });
      const fsModule = fakeFs({
        stats: {
          [good]: { isSymbolicLink: () => false },
          [symlink]: { isSymbolicLink: () => true },
          [fail]: { isSymbolicLink: () => false },
        },
        unlinkError: { [fail]: Object.assign(new Error('denied'), { code: 'EACCES' }) },
      });
      const service = new ArtifactRetentionService({
        db,
        fsModule,
        uploadDir,
        log: silentLog,
      });

      const result = await service.runOnce({ now: NOW });

      expect(result.deleted.ticketAttachments).toBe(1);
      expect(result.failures.ticketAttachments).toBe(3);
      // good is unlinked; fail is attempted and throws; traversal/symlink are skipped.
      expect(fsModule.unlinkSync).toHaveBeenCalledTimes(2);
      expect(fsModule.unlinkSync).toHaveBeenCalledWith(good);
      expect(fsModule.unlinkSync).toHaveBeenCalledWith(fail);
      expect(fsModule.unlinkSync).not.toHaveBeenCalledWith(symlink);
      expect(fsModule.lstatSync).not.toHaveBeenCalledWith('/uploads/tickets/10/../../etc/passwd');

      const deletion = db.calls.find((call) => call.sql.includes('DELETE FROM ticket_attachments'));
      expect(deletion.params).toEqual([1, 7, CUTOFF]);
      expect(deletion.sql).toContain('t.project_id = $2');

      const audit = db.calls.find((call) => call.sql.includes('INSERT INTO harness_events'));
      const payload = JSON.parse(audit.params[3]);
      expect(payload.deleted.ticketAttachments).toBe(1);
      expect(payload.failures.ticketAttachments).toBe(3);
      const serialized = JSON.stringify(payload);
      expect(serialized).not.toContain('good.txt');
      expect(serialized).not.toContain('/uploads');
      expect(serialized).not.toContain('passwd');
    });

    it('FR3 paginates past failing poison rows so later valid attachments still clean with batchSize 1', async () => {
      const uploadDir = '/uploads/tickets';
      const poison = '/uploads/tickets/12/poison.txt';
      const valid = '/uploads/tickets/12/valid.txt';
      const rows = [
        { id: 1, ticket_id: 12, stored_path: poison, created_at: new Date('2020-01-01T00:00:00.000Z') },
        { id: 2, ticket_id: 12, stored_path: valid, created_at: new Date('2020-01-02T00:00:00.000Z') },
        { id: 3, ticket_id: 12, stored_path: '/uploads/tickets/12/later.txt', created_at: new Date('2020-01-03T00:00:00.000Z') },
      ];
      const remaining = new Set([1, 2, 3]);
      const db = createDb((sql, params) => {
        if (sql.includes('FROM harness_privacy_policies')) {
          return { rows: [{ project_id: 7, artifact_retention_days: 30 }] };
        }
        if (sql.includes('SELECT ta.id, ta.ticket_id, ta.stored_path')) {
          const cutoff = new Date(params[1]).getTime();
          const limit = Number(params[2]);
          let candidates = rows.filter(
            (row) => remaining.has(row.id) && row.created_at.getTime() < cutoff
          );
          if (sql.includes('(ta.created_at, ta.id) >')) {
            const cursorAt = new Date(params[3]).getTime();
            const cursorId = Number(params[4]);
            candidates = candidates.filter((row) => (
              row.created_at.getTime() > cursorAt
              || (row.created_at.getTime() === cursorAt && row.id > cursorId)
            ));
          }
          candidates.sort((a, b) => (
            a.created_at.getTime() - b.created_at.getTime() || a.id - b.id
          ));
          return { rows: candidates.slice(0, limit) };
        }
        if (sql.includes('DELETE FROM ticket_attachments')) {
          const id = Number(params[0]);
          if (!remaining.has(id)) return { rowCount: 0, rows: [] };
          remaining.delete(id);
          return { rowCount: 1, rows: [{ id }] };
        }
        if (sql.includes('INSERT INTO harness_events')) return { rows: [] };
        return { rows: [], rowCount: 0 };
      });
      const fsModule = fakeFs({
        stats: {
          [poison]: { isSymbolicLink: () => true },
          [valid]: { isSymbolicLink: () => false },
        },
      });
      const service = new ArtifactRetentionService({
        db,
        fsModule,
        uploadDir,
        log: silentLog,
      });

      const first = await service.runOnce({
        now: NOW,
        batchSize: 1,
        maxBatches: 1,
      });
      expect(first.failures.ticketAttachments).toBe(1);
      expect(first.deleted.ticketAttachments).toBe(0);
      expect(first.capped).toBe(true);
      expect(remaining.has(2)).toBe(true);

      const second = await service.runOnce({
        now: NOW,
        batchSize: 1,
        maxBatches: 1,
      });
      expect(second.failures.ticketAttachments).toBe(0);
      expect(second.deleted.ticketAttachments).toBe(1);
      expect(remaining.has(2)).toBe(false);
      expect(fsModule.unlinkSync).toHaveBeenCalledWith(valid);
      expect(fsModule.unlinkSync).not.toHaveBeenCalledWith(poison);
      expect(fsModule.unlinkSync).toHaveBeenCalledTimes(1);
    });

    it('FR3 treats a missing file as absent but still removes the expired row', async () => {
      const uploadDir = '/uploads/tickets';
      const missing = '/uploads/tickets/11/missing.txt';
      const db = createDb((sql) => {
        if (sql.includes('FROM harness_privacy_policies')) {
          return { rows: [{ project_id: 7, artifact_retention_days: 30 }] };
        }
        if (sql.includes('SELECT ta.id, ta.ticket_id, ta.stored_path')) {
          return { rows: [{ id: 5, ticket_id: 11, stored_path: missing }] };
        }
        if (sql.includes('DELETE FROM ticket_attachments')) {
          return { rowCount: 1, rows: [{ id: 5 }] };
        }
        return { rows: [], rowCount: 0 };
      });
      const fsModule = {
        lstatSync: jest.fn(() => {
          throw Object.assign(new Error('not found'), { code: 'ENOENT' });
        }),
        unlinkSync: jest.fn(),
      };
      const service = new ArtifactRetentionService({
        db,
        fsModule,
        uploadDir,
        log: silentLog,
      });
      const result = await service.runOnce({ now: NOW });
      expect(result.deleted.ticketAttachments).toBe(1);
      expect(result.failures.ticketAttachments).toBe(0);
      expect(fsModule.unlinkSync).not.toHaveBeenCalled();
    });
  });

  describe('worker scheduling', () => {
    it('FR2 starts immediately, runs on the interval and stops cleanly', async () => {
      jest.useFakeTimers();
      const service = new ArtifactRetentionService({ db: createDb(), log: silentLog });
      const runOnce = jest.spyOn(service, 'runOnce').mockResolvedValue({
        projectsProcessed: 0,
        projectsFailed: 0,
        projects: [],
        deleted: Object.fromEntries(ARTIFACT_CLASSES.map((name) => [name, 0])),
        failures: Object.fromEntries(ARTIFACT_CLASSES.map((name) => [name, 0])),
        capped: false,
      });

      const stop = service.start({ intervalMs: 60000, log: silentLog });
      expect(runOnce).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(60000);
      expect(runOnce).toHaveBeenCalledTimes(2);
      stop();
      jest.advanceTimersByTime(60000);
      expect(runOnce).toHaveBeenCalledTimes(2);
    });

    it('FR2 disables the loop when interval is zero', () => {
      const service = new ArtifactRetentionService({ db: createDb(), log: silentLog });
      const runOnce = jest.spyOn(service, 'runOnce');
      const stop = service.start({ intervalMs: 0, log: silentLog });
      stop();
      expect(runOnce).not.toHaveBeenCalled();
    });
  });
});
