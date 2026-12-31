const UsageLogger = require('../services/UsageLogger');
const { calculateCost } = require('../utils/pricing');

jest.mock('../db', () => ({
  pool: {
    query: jest.fn().mockResolvedValue({ rows: [] }),
  },
}));

const { pool } = require('../db');

describe('UsageLogger', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('log', () => {
    it('should log usage with correct values', async () => {
      pool.query.mockResolvedValueOnce({ rows: [{}] });

      await UsageLogger.log(1, 2, 'claude', 'claude-sonnet-4-20250514', {
        input_tokens: 1000,
        output_tokens: 500,
      }, 150, 10);

      expect(pool.query).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO usage_logs'),
        [1, 2, 'claude', 'claude-sonnet-4-20250514', 1000, 500, expect.any(Number), 150, 10, null, null]
      );

      const cost = calculateCost('claude-sonnet-4-20250514', 1000, 500);
      expect(pool.query.mock.calls[0][1][6]).toBeCloseTo(cost);
    });

    it('should handle missing usage fields', async () => {
      pool.query.mockResolvedValueOnce({ rows: [{}] });

      await UsageLogger.log(1, 2, 'openai', 'gpt-4o', {}, 100, null);

      expect(pool.query).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO usage_logs'),
        [1, 2, 'openai', 'gpt-4o', 0, 0, 0, 100, null, null, null]
      );
    });

    it('updates ticket_planning usage columns for normal planning logging', async () => {
      pool.query.mockResolvedValue({ rows: [] });

      await UsageLogger.log(
        1,
        2,
        'openai',
        'gpt-4o',
        { input_tokens: 10, output_tokens: 5 },
        100,
        10,
        { planningStage: 'planning', fileKey: '01_ARCHITECT_REQUIREMENT.md' }
      );

      const sqls = pool.query.mock.calls.map(call => call[0]);
      expect(sqls.some(sql => sql.includes('INSERT INTO usage_logs'))).toBe(true);
      expect(sqls.some(sql => sql.includes('UPDATE ticket_planning'))).toBe(true);
      expect(sqls.some(sql => sql.includes('INSERT INTO telemetry_events'))).toBe(true);
    });

    it('skips ticket_planning updates in preview mode while still recording usage', async () => {
      pool.query.mockResolvedValue({ rows: [] });

      await UsageLogger.log(
        1,
        2,
        'openai',
        'gpt-4o',
        { input_tokens: 10, output_tokens: 5 },
        100,
        10,
        {
          planningStage: 'planning_draft',
          fileKey: '01_ARCHITECT_REQUIREMENT.md',
          skipPlanningUpdate: true,
        }
      );

      const sqls = pool.query.mock.calls.map(call => call[0]);
      expect(sqls.some(sql => sql.includes('INSERT INTO usage_logs'))).toBe(true);
      expect(sqls.some(sql => /UPDATE\s+ticket_planning/i.test(sql))).toBe(false);
      expect(sqls.some(sql => sql.includes('INSERT INTO telemetry_events'))).toBe(true);
    });
  });

  describe('getProjectUsage', () => {
    it('should return aggregated usage by provider and model', async () => {
      pool.query.mockResolvedValueOnce({
        rows: [
          {
            provider_type: 'claude',
            model: 'claude-sonnet-4-20250514',
            total_in: 10000,
            total_out: 5000,
            total_cost: 0.105,
            total_calls: 5,
          },
        ],
      });

      const since = new Date('2026-01-01');
      const until = new Date('2026-06-30');

      const result = await UsageLogger.getProjectUsage(1, since, until);

      expect(result).toHaveLength(1);
      expect(result[0].provider_type).toBe('claude');
      expect(parseInt(result[0].total_in)).toBe(10000);
    });
  });

  describe('getUserUsage', () => {
    it('should return aggregated usage by project and model', async () => {
      pool.query.mockResolvedValueOnce({
        rows: [
          {
            project_name: 'Test Project',
            provider_type: 'openai',
            model: 'gpt-4o',
            total_cost: 0.05,
            total_calls: 3,
          },
        ],
      });

      const since = new Date('2026-01-01');
      const until = new Date('2026-06-30');

      const result = await UsageLogger.getUserUsage(1, since, until);

      expect(result).toHaveLength(1);
      expect(result[0].project_name).toBe('Test Project');
    });
  });

  describe('getTotalUsage', () => {
    it('should return total usage for a project', async () => {
      pool.query.mockResolvedValueOnce({
        rows: [{
          total_in: 50000,
          total_out: 25000,
          total_cost: 0.5,
          total_calls: 20,
        }],
      });

      const since = new Date('2026-01-01');
      const until = new Date('2026-06-30');

      const result = await UsageLogger.getTotalUsage(1, since, until);

      expect(result.total_in).toBe(50000);
      expect(result.total_cost).toBe(0.5);
    });

    it('should return zeros if no usage found', async () => {
      pool.query.mockResolvedValueOnce({ rows: [null] });

      const since = new Date('2026-01-01');
      const until = new Date('2026-06-30');

      const result = await UsageLogger.getTotalUsage(1, since, until);

      expect(result.total_in).toBe(0);
      expect(result.total_cost).toBe(0);
    });
  });

});
