const fs = require('fs');
const path = require('path');
const TemplateService = require('../services/TemplateService');
const { pool } = require('../db');

describe('TemplateService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('getArchitectTemplate', () => {
    it('returns 5 required template file definitions', () => {
      const result = TemplateService.getArchitectTemplate();

      expect(result).toHaveLength(5);
      expect(result.map(f => f.key)).toEqual([
        '00_ARCHITECT_CHECKLIST.md',
        '01_ARCHITECT_REQUIREMENT.md',
        '02_ARCHITECT_DESIGN.md',
        '03_ARCHITECT_IMPLEMENTATION.md',
        '04_SPECIFICATION.md',
      ]);
      expect(result.every(f => f.required)).toBe(true);
    });
  });

  describe('repo/product template drift (fg-50 FR2)', () => {
    const planning = path.resolve(__dirname, '../../../planning');
    const keys = [
      '00_ARCHITECT_CHECKLIST.md',
      '01_ARCHITECT_REQUIREMENT.md',
      '02_ARCHITECT_DESIGN.md',
      '03_ARCHITECT_IMPLEMENTATION.md',
      '04_SPECIFICATION.md',
    ];

    function headings(text) {
      return text
        .split('\n')
        .filter((line) => /^#{2,3} /.test(line))
        .map((line) => line.trim());
    }

    // Intentional product-only sections (repo templates omit them).
    const productOnly = {
      '00_ARCHITECT_CHECKLIST.md': ['## Ticket map'],
      '01_ARCHITECT_REQUIREMENT.md': ['## Open questions'],
      '02_ARCHITECT_DESIGN.md': ['## Data flow', '## Open questions'],
      '03_ARCHITECT_IMPLEMENTATION.md': ['## Verification commands', '## Review checklist'],
      '04_SPECIFICATION.md': [],
    };

    function unexpectedHeadings(repoText, productText, allow = []) {
      const repo = new Set(headings(repoText));
      return headings(productText).filter(
        (heading) => !repo.has(heading) && !allow.includes(heading)
      );
    }

    it('keeps every required repo 00–04 heading in the product templates', () => {
      for (const key of keys) {
        const repo = fs.readFileSync(path.join(planning, key), 'utf8');
        const product = TemplateService.getArchitectTemplateContent(key);
        for (const heading of headings(repo)) {
          expect(product).toContain(heading);
        }
      }
    });

    it('rejects product-only headings unless they are on the allowlist', () => {
      for (const key of keys) {
        const repo = fs.readFileSync(path.join(planning, key), 'utf8');
        const product = TemplateService.getArchitectTemplateContent(key);
        expect(unexpectedHeadings(repo, product, productOnly[key])).toEqual([]);
      }
    });

    it('proves a product-only drift probe would fail the comparison', () => {
      const repo = '# 02 — Design\n\n## Design summary\n';
      const product = '# 02 — Design\n\n## Design summary\n\n## Product-only drift probe\n';
      expect(unexpectedHeadings(repo, product)).toEqual(['## Product-only drift probe']);
    });

    it('keeps the 01 assumptions/change-impact and 02 failure/security risk sections', () => {
      const requirement = TemplateService.getArchitectTemplateContent('01_ARCHITECT_REQUIREMENT.md');
      const design = TemplateService.getArchitectTemplateContent('02_ARCHITECT_DESIGN.md');
      for (const heading of ['## Assumptions', '## Change impact']) {
        expect(requirement).toContain(heading);
      }
      for (const heading of ['## Failure modes and recovery', '## Security considerations']) {
        expect(design).toContain(heading);
      }
    });

    it('keeps the lightweight 00 assumptions and change-impact sections', () => {
      const lightweight = fs.readFileSync(
        path.join(planning, 'lightweight', '00_ARCHITECT_CHECKLIST.md'),
        'utf8'
      );
      expect(lightweight).toContain('## Assumptions');
      expect(lightweight).toContain('## Change impact');
    });

    it('teaches YAML frontmatter instead of a legacy Status line', () => {
      const checklist = TemplateService.getArchitectTemplateContent('00_ARCHITECT_CHECKLIST.md');
      expect(checklist.startsWith('---\n')).toBe(true);
      expect(checklist).toContain('status: planned');
      expect(checklist).not.toMatch(/^\*\*Status\*\*/m);
    });
  });

  describe('getTechnicalTemplate', () => {
    it('returns 3 required template file definitions', () => {
      const result = TemplateService.getTechnicalTemplate();

      expect(result).toHaveLength(3);
      expect(result.map(f => f.key)).toEqual([
        '01_TECHNICAL_REQUIREMENT.md',
        '02_TECHNICAL_DESIGN.md',
        '03_TECHNICAL_IMPLEMENTATION.md',
      ]);
    });
  });

  describe('getSimpleTemplate', () => {
    it('returns 1 required template file definition', () => {
      const result = TemplateService.getSimpleTemplate();

      expect(result).toHaveLength(1);
      expect(result[0].key).toBe('01_SIMPLE_TASKS.md');
    });
  });

  describe('getSpecificationTemplate', () => {
    it('returns 1 required template file definition', () => {
      const result = TemplateService.getSpecificationTemplate();

      expect(result).toHaveLength(1);
      expect(result[0].key).toBe('04_SPECIFICATION.md');
    });
  });

  describe('getArchitectTemplateContent', () => {
    it('returns non-empty content for each known key', () => {
      const keys = ['00_ARCHITECT_CHECKLIST.md', '01_ARCHITECT_REQUIREMENT.md', '02_ARCHITECT_DESIGN.md', '03_ARCHITECT_IMPLEMENTATION.md', '04_SPECIFICATION.md'];

      keys.forEach(key => {
        const content = TemplateService.getArchitectTemplateContent(key);
        expect(content).toBeTruthy();
        expect(content.length).toBeGreaterThan(0);
        expect(content).toContain('# ');
      });
    });

    it('renders today\'s date in dynamic fields', () => {
      const content = TemplateService.getArchitectTemplateContent('00_ARCHITECT_CHECKLIST.md');
      const today = new Date().toISOString().split('T')[0];
      expect(content).toContain(today);
    });

    it('returns empty string for unknown key', () => {
      const content = TemplateService.getArchitectTemplateContent('unknown.md');
      expect(content).toBe('');
    });

    it('keeps each fact in one document', () => {
      const checklist = TemplateService.getArchitectTemplateContent('00_ARCHITECT_CHECKLIST.md');
      const requirement = TemplateService.getArchitectTemplateContent('01_ARCHITECT_REQUIREMENT.md');
      const design = TemplateService.getArchitectTemplateContent('02_ARCHITECT_DESIGN.md');
      const implementation = TemplateService.getArchitectTemplateContent('03_ARCHITECT_IMPLEMENTATION.md');
      const specification = TemplateService.getArchitectTemplateContent('04_SPECIFICATION.md');

      // Status and deferred scope live only in 00.
      expect(checklist).toContain('Deferred register');
      [requirement, design, implementation, specification].forEach((content) => {
        expect(content).not.toContain('Pending Scope');
      });

      // Requirements are numbered once, in 01.
      expect(requirement).toContain('| FR1 |');
      expect(requirement).toContain('| NFR1 |');

      // The requirement-to-test contract lives only in 03.
      expect(implementation).toContain('Verification matrix');
      expect(specification).not.toContain('Verification matrix');
    });
  });

  describe('getTechnicalTemplateContent', () => {
    it('returns non-empty content for each known key', () => {
      const keys = ['01_TECHNICAL_REQUIREMENT.md', '02_TECHNICAL_DESIGN.md', '03_TECHNICAL_IMPLEMENTATION.md'];

      keys.forEach(key => {
        const content = TemplateService.getTechnicalTemplateContent(key);
        expect(content).toBeTruthy();
        expect(content.length).toBeGreaterThan(0);
      });
    });

    it('renders today\'s date in dynamic fields', () => {
      const content = TemplateService.getTechnicalTemplateContent('01_TECHNICAL_REQUIREMENT.md');
      const today = new Date().toISOString().split('T')[0];
      expect(content).toContain(today);
    });

    it('returns empty string for unknown key', () => {
      const content = TemplateService.getTechnicalTemplateContent('unknown.md');
      expect(content).toBe('');
    });
  });

  describe('getSimpleTemplateContent', () => {
    it('returns non-empty content for known key', () => {
      const content = TemplateService.getSimpleTemplateContent('01_SIMPLE_TASKS.md');
      expect(content).toBeTruthy();
      expect(content.length).toBeGreaterThan(0);
      expect(content).toContain('Task List');
    });

    it('renders today\'s date in dynamic fields', () => {
      const content = TemplateService.getSimpleTemplateContent('01_SIMPLE_TASKS.md');
      const today = new Date().toISOString().split('T')[0];
      expect(content).toContain(today);
    });

    it('returns empty string for unknown key', () => {
      const content = TemplateService.getSimpleTemplateContent('unknown.md');
      expect(content).toBe('');
    });
  });

  describe('getSpecificationTemplateContent', () => {
    it('returns non-empty content for known key', () => {
      const content = TemplateService.getSpecificationTemplateContent('04_SPECIFICATION.md');
      expect(content).toBeTruthy();
      expect(content.length).toBeGreaterThan(0);
      expect(content).toContain('Execution Spec');
    });

    it('returns empty string for unknown key', () => {
      const content = TemplateService.getSpecificationTemplateContent('unknown.md');
      expect(content).toBe('');
    });
  });

  describe('list', () => {
    it('queries templates with LEFT JOIN for creator name', async () => {
      const mockRows = [{ id: 't1', name: 'Template 1', created_by_name: 'Admin' }];
      pool.query.mockResolvedValueOnce({ rows: mockRows });

      const result = await TemplateService.list('proj-1', 'user-1');

      expect(pool.query).toHaveBeenCalledWith(
        expect.stringContaining('LEFT JOIN users u ON pt.created_by = u.id'),
        ['proj-1']
      );
      expect(result).toEqual(mockRows);
    });
  });

  describe('create', () => {
    it('creates template with JSON.stringify for file_definitions', async () => {
      const mockRow = { id: 't1', name: 'New Template' };
      const fileDefs = [{ key: 'test.md', content: 'content' }];
      pool.query.mockResolvedValueOnce({ rows: [mockRow] });

      const result = await TemplateService.create('proj-1', 'New Template', 'desc', fileDefs, 'user-1');

      expect(pool.query).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO project_templates'),
        ['proj-1', 'New Template', 'desc', JSON.stringify(fileDefs), 'user-1']
      );
      expect(result).toEqual(mockRow);
    });

    it('passes null for description when omitted', async () => {
      const mockRow = { id: 't1' };
      pool.query.mockResolvedValueOnce({ rows: [mockRow] });

      await TemplateService.create('proj-1', 'No Desc', null, [], 'user-1');

      expect(pool.query).toHaveBeenCalledWith(
        expect.any(String),
        expect.arrayContaining([null])
      );
    });
  });

  describe('apply', () => {
    it('throws NotFoundError for missing template', async () => {
      pool.query.mockResolvedValueOnce({ rows: [] });

      await expect(TemplateService.apply('t1', 'missing', 'user-1')).rejects.toThrow('Template not found');
    });

    it('applies template files in transaction', async () => {
      const mockTemplate = { id: 't1', file_definitions: JSON.stringify([{ key: 'a.md', content: 'ca' }, { key: 'b.md', content: 'cb' }]), name: 'Test' };
      const mockClient = {
        query: jest.fn()
          .mockResolvedValueOnce(null) // BEGIN
          .mockResolvedValueOnce(null) // INSERT a.md
          .mockResolvedValueOnce(null) // INSERT b.md
          .mockResolvedValueOnce(null) // UPDATE tickets
          .mockResolvedValueOnce(null), // COMMIT
        release: jest.fn(),
      };
      pool.query.mockResolvedValueOnce({ rows: [mockTemplate] });
      pool.connect.mockResolvedValueOnce(mockClient);

      const result = await TemplateService.apply('ticket-1', 't1', 'user-1');

      expect(mockClient.query).toHaveBeenNthCalledWith(1, 'BEGIN');
      expect(mockClient.query).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('INSERT INTO ticket_planning'),
        ['ticket-1', 'a.md', 'ca', 'user-1']
      );
      expect(mockClient.query).toHaveBeenNthCalledWith(
        3,
        expect.stringContaining('INSERT INTO ticket_planning'),
        ['ticket-1', 'b.md', 'cb', 'user-1']
      );
      expect(mockClient.query).toHaveBeenNthCalledWith(4, expect.stringContaining('UPDATE tickets'), ['Test', 'ticket-1']);
      expect(mockClient.query).toHaveBeenNthCalledWith(5, 'COMMIT');
      expect(result).toEqual([{ key: 'a.md', content: 'ca' }, { key: 'b.md', content: 'cb' }]);
    });

    it('applies a template when pg returns file_definitions as parsed JSONB', async () => {
      const mockTemplate = {
        id: 't1',
        file_definitions: [{ key: 'a.md', content: 'ca' }],
        name: 'Test',
      };
      const mockClient = {
        query: jest.fn().mockResolvedValue(null),
        release: jest.fn(),
      };
      pool.query.mockResolvedValueOnce({ rows: [mockTemplate] });
      pool.connect.mockResolvedValueOnce(mockClient);

      const result = await TemplateService.apply('ticket-1', 't1', 'user-1');

      expect(result).toEqual([{ key: 'a.md', content: 'ca' }]);
      expect(mockClient.query).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO ticket_planning'),
        ['ticket-1', 'a.md', 'ca', 'user-1']
      );
    });

    it.each([
      ['an object', { key: 'a.md' }],
      ['a number', 42],
      ['malformed JSON', '{not json'],
    ])('rejects corrupt file_definitions stored as %s', async (_label, fileDefinitions) => {
      pool.query.mockResolvedValueOnce({
        rows: [{ id: 't1', file_definitions: fileDefinitions, name: 'Test' }],
      });

      const error = await TemplateService.apply('ticket-1', 't1', 'user-1').catch(err => err);

      expect(error).toMatchObject({ code: 'DATA_INTEGRITY_ERROR', statusCode: 500 });
      expect(error.message).toContain('has invalid file_definitions; expected an array');
      expect(pool.connect).not.toHaveBeenCalled();
    });

    it('rolls back on error', async () => {
      const mockTemplate = { id: 't1', file_definitions: JSON.stringify([{ key: 'a.md', content: 'ca' }]), name: 'Test' };
      const mockClient = {
        query: jest.fn()
          .mockResolvedValueOnce(null) // BEGIN
          .mockRejectedValueOnce(new Error('DB error')), // INSERT fails
        release: jest.fn(),
      };
      pool.query.mockResolvedValueOnce({ rows: [mockTemplate] });
      pool.connect.mockResolvedValueOnce(mockClient);

      await expect(TemplateService.apply('ticket-1', 't1', 'user-1')).rejects.toThrow('DB error');

      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
    });
  });

  describe('delete', () => {
    it('deletes template with ownership guard', async () => {
      const mockRow = { id: 't1', name: 'Deleted' };
      pool.query.mockResolvedValueOnce({ rows: [mockRow] });

      const result = await TemplateService.delete('t1', 'user-1');

      expect(pool.query).toHaveBeenCalledWith(
        'DELETE FROM project_templates WHERE id = $1 AND created_by = $2 RETURNING *',
        ['t1', 'user-1']
      );
      expect(result).toEqual(mockRow);
    });

    it('returns undefined when not owned by user', async () => {
      pool.query.mockResolvedValueOnce({ rows: [] });

      const result = await TemplateService.delete('t1', 'other-user');

      expect(result).toBeUndefined();
    });
  });
});
