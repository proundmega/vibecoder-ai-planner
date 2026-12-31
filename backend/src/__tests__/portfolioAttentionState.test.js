jest.mock('../db', () => ({
  pool: { query: jest.fn() },
}));

const { pool } = require('../db');
const PortfolioService = require('../services/PortfolioService');
const {
  ValidationError,
  ForbiddenError,
  ConflictError,
} = require('../errors/HttpError');

const OWNER = { userId: 7, role: 'member' };
const OTHER = { userId: 8, role: 'member' };
const ORIGINAL_MAX_VIEWS = process.env.PORTFOLIO_MAX_SAVED_VIEWS;

afterEach(() => {
  if (ORIGINAL_MAX_VIEWS === undefined) delete process.env.PORTFOLIO_MAX_SAVED_VIEWS;
  else process.env.PORTFOLIO_MAX_SAVED_VIEWS = ORIGINAL_MAX_VIEWS;
});

function mockAttentionAndStates(states = [], { projectVisible = true } = {}) {
  pool.query.mockImplementation((sql) => {
    if (sql.includes('SELECT 1 FROM projects p')) {
      return Promise.resolve({ rows: projectVisible ? [{ ok: 1 }] : [] });
    }
    if (sql.includes('FROM portfolio_attention_states')) {
      return Promise.resolve({ rows: states });
    }
    if (sql.includes('FROM approval_requests a')) {
      return Promise.resolve({
        rows: [{
          approval_id: 10,
          created_at: '2026-12-10T10:00:00.000Z',
          ticket_id: 42,
          ticket_title: 'Add filtering',
          project_id: 1,
          project_name: 'Alpha',
        }],
      });
    }
    if (sql.includes('FROM tickets t') && sql.includes("t.phase = 'blocked'")) {
      return Promise.resolve({
        rows: [{
          ticket_id: 43,
          project_id: 1,
          ticket_title: 'Blocked work',
          updated_at: '2026-12-10T12:00:00.000Z',
          project_name: 'Alpha',
        }],
      });
    }
    return Promise.resolve({ rows: [] });
  });
}

function stateRow(overrides = {}) {
  return {
    attention_id: 'approval:10',
    project_id: 1,
    project_name: undefined,
    item_type: 'approval',
    state: 'read',
    created_at: '2026-12-10T10:00:00.000Z',
    updated_at: '2026-12-10T10:05:00.000Z',
    ...overrides,
  };
}

describe('PortfolioService attention state and views fg-181', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.AUTONOMY_GLOBAL_KILL_SWITCH = 'false';
  });

  test('FR3 getAttention defaults items to unread and preserves existing feed output', async () => {
    mockAttentionAndStates([]);
    const result = await PortfolioService.getAttention(OWNER);
    expect(result.items.length).toBeGreaterThan(0);
    for (const item of result.items) {
      expect(item.state).toBe('unread');
      expect(item.stateUpdatedAt).toBeNull();
    }
    const stateQuery = pool.query.mock.calls.find(([sql]) => (
      sql.includes('FROM portfolio_attention_states')
    ));
    expect(stateQuery).toBeDefined();
    expect(stateQuery[1][0]).toBe(7);
    expect(Array.isArray(stateQuery[1][1])).toBe(true);
  });

  test('FR3 getAttention annotates per-user state and filters dismissed items by default', async () => {
    mockAttentionAndStates([
      stateRow({ attention_id: 'approval:10', project_id: 1, state: 'dismissed' }),
      stateRow({
        attention_id: 'ticket_blocked:43',
        project_id: 1,
        item_type: 'ticket_blocked',
        state: 'read',
      }),
      stateRow({
        attention_id: 'approval:10',
        project_id: 99,
        state: 'read',
      }),
    ]);
    const active = await PortfolioService.getAttention(OWNER);
    expect(active.items.map(item => item.id)).toEqual(['ticket_blocked:43']);
    expect(active.items[0]).toMatchObject({
      state: 'read',
      stateUpdatedAt: '2026-12-10T10:05:00.000Z',
    });

    const all = await PortfolioService.getAttention(OWNER, { state: 'all' });
    const approval = all.items.find(item => item.id === 'approval:10');
    expect(approval.state).toBe('dismissed');

    const dismissed = await PortfolioService.getAttention(OWNER, { state: 'dismissed' });
    expect(dismissed.items.map(item => item.id)).toEqual(['approval:10']);

    const read = await PortfolioService.getAttention(OWNER, { state: 'read' });
    expect(read.items.map(item => item.id)).toEqual(['ticket_blocked:43']);

    const unread = await PortfolioService.getAttention(OWNER, { state: 'unread' });
    expect(unread.items).toEqual([]);

    await expect(
      PortfolioService.getAttention(OWNER, { state: 'bogus' })
    ).rejects.toBeInstanceOf(ValidationError);
  });

  test('FR3/FR4 state annotation ignores another project match for the same item id', async () => {
    mockAttentionAndStates([
      stateRow({ attention_id: 'approval:10', project_id: 99, state: 'dismissed' }),
    ]);
    const result = await PortfolioService.getAttention(OWNER, { state: 'all' });
    const approval = result.items.find(item => item.id === 'approval:10');
    expect(approval.state).toBe('unread');
  });

  test('FR4 setAttentionState is idempotent and scoped to the user and visible project', async () => {
    const returned = stateRow({
      attention_id: 'approval:10',
      project_id: 1,
      item_type: 'approval',
      state: 'read',
      updated_at: '2026-12-10T10:05:00.000Z',
    });
    pool.query.mockImplementation((sql, params) => {
      if (sql.includes('SELECT 1 FROM projects p')) {
        return Promise.resolve({ rows: params[2] === 1 ? [{ ok: 1 }] : [] });
      }
      if (sql.includes('INSERT INTO portfolio_attention_states')) {
        return Promise.resolve({ rows: [returned] });
      }
      return Promise.resolve({ rows: [] });
    });

    const first = await PortfolioService.setAttentionState(OWNER, {
      itemId: 'approval:10',
      projectId: 1,
      state: 'read',
    });
    const second = await PortfolioService.setAttentionState(OWNER, {
      itemId: 'approval:10',
      projectId: 1,
      state: 'read',
    });
    expect(first).toEqual(second);
    expect(first.state).toEqual({
      itemId: 'approval:10',
      projectId: 1,
      itemType: 'approval',
      state: 'read',
      createdAt: '2026-12-10T10:00:00.000Z',
      updatedAt: '2026-12-10T10:05:00.000Z',
    });
    const upsertCalls = pool.query.mock.calls.filter(([sql]) => (
      sql.includes('INSERT INTO portfolio_attention_states')
    ));
    expect(upsertCalls).toHaveLength(2);
    expect(upsertCalls[0][0]).toContain('ON CONFLICT (user_id, attention_id)');
    expect(upsertCalls[0][1]).toEqual([7, 'approval:10', 1, 'approval', 'read']);

    await expect(
      PortfolioService.setAttentionState(OWNER, {
        itemId: 'approval:10',
        projectId: 99,
        state: 'read',
      })
    ).rejects.toBeInstanceOf(ForbiddenError);

    await expect(
      PortfolioService.setAttentionState(OTHER, {
        itemId: 'approval:999',
        projectId: 1,
        state: 'dismissed',
      })
    ).resolves.toMatchObject({ state: { state: 'read' } });
  });

  test('FR4 setAttentionState validates actor, item identity, project and state', async () => {
    await expect(
      PortfolioService.setAttentionState({ agent: true, userId: 7 }, {
        itemId: 'approval:10', projectId: 1, state: 'read',
      })
    ).rejects.toBeInstanceOf(ForbiddenError);

    for (const input of [
      { itemId: 'approval:10', projectId: 1, state: 'bogus' },
      { itemId: 'secret:10', projectId: 1, state: 'read' },
      { itemId: 'not-an-id', projectId: 1, state: 'read' },
      { itemId: 'approval:10', projectId: 0, state: 'read' },
      { itemId: '', projectId: 1, state: 'read' },
    ]) {
      await expect(
        PortfolioService.setAttentionState(OWNER, input)
      ).rejects.toBeInstanceOf(ValidationError);
    }
    expect(pool.query).not.toHaveBeenCalled();
  });

  test('FR4 listAttentionStates returns bounded own rows and checks project visibility', async () => {
    pool.query.mockImplementation((sql) => {
      if (sql.includes('SELECT 1 FROM projects p')) return Promise.resolve({ rows: [{ ok: 1 }] });
      if (sql.includes('FROM portfolio_attention_states')) {
        return Promise.resolve({
          rows: [stateRow({ attention_id: 'approval:10', state: 'dismissed' })],
        });
      }
      return Promise.resolve({ rows: [] });
    });
    const result = await PortfolioService.listAttentionStates(OWNER, { projectId: 1 });
    expect(result.limit).toBe(500);
    expect(result.states).toEqual([{
      itemId: 'approval:10',
      projectId: 1,
      itemType: 'approval',
      state: 'dismissed',
      createdAt: '2026-12-10T10:00:00.000Z',
      updatedAt: '2026-12-10T10:05:00.000Z',
    }]);
    const listCall = pool.query.mock.calls.find(([sql]) => (
      sql.includes('FROM portfolio_attention_states')
    ));
    expect(listCall[0]).toContain('s.user_id = $2');
    expect(listCall[0]).toContain('JOIN projects p');
    expect(listCall[0]).toContain('p.deleted_at IS NULL');
    expect(listCall[0]).toContain('p.owner_id = $2');
    expect(listCall[0]).toContain('LIMIT $4');
    expect(listCall[1]).toEqual([false, 7, 1, 500]);

    mockAttentionAndStates([], { projectVisible: false });
    await expect(
      PortfolioService.listAttentionStates(OWNER, { projectId: 99 })
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  test('FR4 unfiltered listAttentionStates applies project visibility predicate', async () => {
    pool.query.mockResolvedValue({ rows: [] });
    const result = await PortfolioService.listAttentionStates(OWNER);
    expect(result).toEqual({ states: [], limit: 500 });
    const listCall = pool.query.mock.calls.find(([sql]) => (
      sql.includes('FROM portfolio_attention_states s')
    ));
    expect(listCall[0]).toContain('JOIN projects p ON p.id = s.project_id');
    expect(listCall[0]).toContain('p.deleted_at IS NULL');
    expect(listCall[0]).toContain('p.owner_id = $2');
    expect(listCall[0]).toContain('EXISTS (');
    expect(listCall[1]).toEqual([false, 7, 500]);
  });

  test('FR5 saved views are per-user, bounded, sanitized and idempotent', async () => {
    process.env.PORTFOLIO_MAX_SAVED_VIEWS = '1';
    const viewRow = {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Critical Alpha',
      filters: { projectId: 1, state: 'active', severity: 'critical' },
      created_at: '2026-12-10T10:00:00.000Z',
      updated_at: '2026-12-10T10:00:00.000Z',
    };
    let existing = [];
    pool.query.mockImplementation((sql, params) => {
      if (sql.includes('SELECT 1 FROM projects p')) {
        return Promise.resolve({ rows: params[2] === 1 ? [{ ok: 1 }] : [] });
      }
      if (sql.includes('SELECT id FROM portfolio_saved_views')) {
        return Promise.resolve({ rows: existing });
      }
      if (sql.includes('SELECT COUNT(*)::int AS count FROM portfolio_saved_views')) {
        return Promise.resolve({ rows: [{ count: existing.length }] });
      }
      if (sql.includes('INSERT INTO portfolio_saved_views')) {
        existing = [{ id: viewRow.id }];
        return Promise.resolve({ rows: [viewRow] });
      }
      if (sql.includes('DELETE FROM portfolio_saved_views')) {
        const found = params[0] === viewRow.id && params[1] === 7;
        return Promise.resolve({ rows: found ? [{ id: viewRow.id }] : [] });
      }
      if (sql.includes('FROM portfolio_saved_views')) {
        return Promise.resolve({ rows: [viewRow] });
      }
      return Promise.resolve({ rows: [] });
    });

    const saved = await PortfolioService.saveView(OWNER, {
      name: '  Critical Alpha ',
      filters: { projectId: 1, severity: 'critical', state: 'active' },
    });
    expect(saved.view).toEqual({
      id: viewRow.id,
      name: 'Critical Alpha',
      filters: { projectId: 1, state: 'active', severity: 'critical' },
      createdAt: '2026-12-10T10:00:00.000Z',
      updatedAt: '2026-12-10T10:00:00.000Z',
    });
    const insertCall = pool.query.mock.calls.find(([sql]) => (
      sql.includes('INSERT INTO portfolio_saved_views')
    ));
    expect(insertCall[0]).toContain('ON CONFLICT (user_id, name)');
    expect(insertCall[1]).toEqual([
      7,
      'Critical Alpha',
      JSON.stringify({ projectId: 1, severity: 'critical', state: 'active' }),
    ]);

    // Updating the existing named view does not hit the per-user cap.
    await expect(PortfolioService.saveView(OWNER, {
      name: 'Critical Alpha',
      filters: { state: 'all' },
    })).resolves.toMatchObject({ view: { id: viewRow.id } });

    const listed = await PortfolioService.listSavedViews(OWNER);
    expect(listed.views).toHaveLength(1);
    expect(listed.views[0].filters).toEqual(viewRow.filters);

    const deletedOwn = await PortfolioService.deleteView(OWNER, viewRow.id);
    expect(deletedOwn).toEqual({ id: viewRow.id, deleted: true });
    const deletedOther = await PortfolioService.deleteView(OTHER, viewRow.id);
    expect(deletedOther).toEqual({ id: viewRow.id, deleted: false });

    await expect(PortfolioService.deleteView(OWNER, 'nope')).rejects
      .toBeInstanceOf(ValidationError);
    await expect(PortfolioService.saveView(OWNER, {
      name: '',
      filters: {},
    })).rejects.toBeInstanceOf(ValidationError);
    await expect(PortfolioService.saveView(OWNER, {
      name: 'Bad filter',
      filters: { unknown: true },
    })).rejects.toBeInstanceOf(ValidationError);
    await expect(PortfolioService.saveView(OWNER, {
      name: 'Bad severity',
      filters: { severity: 'urgent' },
    })).rejects.toBeInstanceOf(ValidationError);
    await expect(PortfolioService.saveView(OWNER, {
      name: 'Hidden project',
      filters: { projectId: 99 },
    })).rejects.toBeInstanceOf(ForbiddenError);

    // New name when at the cap is rejected.
    existing = [];
    pool.query.mockImplementation((sql) => {
      if (sql.includes('SELECT 1 FROM projects p')) return Promise.resolve({ rows: [{ ok: 1 }] });
      if (sql.includes('SELECT id FROM portfolio_saved_views')) return Promise.resolve({ rows: [] });
      if (sql.includes('SELECT COUNT(*)::int AS count FROM portfolio_saved_views')) {
        return Promise.resolve({ rows: [{ count: 1 }] });
      }
      return Promise.resolve({ rows: [] });
    });
    await expect(PortfolioService.saveView(OWNER, {
      name: 'Second view',
      filters: {},
    })).rejects.toBeInstanceOf(ConflictError);
  });
});
