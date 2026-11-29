const { updateProjectSchema } = require('../validators/projects');

describe('updateProjectSchema baseBranch (fg-36a)', () => {
  const base = { name: 'Project', description: 'Desc' };

  it('accepts a valid branch', () => {
    const { error, value } = updateProjectSchema.validate({
      ...base,
      baseBranch: 'release/2026',
    });
    expect(error).toBeUndefined();
    expect(value.baseBranch).toBe('release/2026');
  });

  it('accepts an empty value to clear the override', () => {
    const { error, value } = updateProjectSchema.validate({
      ...base,
      baseBranch: '',
    });
    expect(error).toBeUndefined();
    expect(value.baseBranch).toBe('');
  });

  it('accepts an omitted override', () => {
    const { error } = updateProjectSchema.validate(base);
    expect(error).toBeUndefined();
  });

  it('rejects an invalid git ref', () => {
    const { error } = updateProjectSchema.validate({
      ...base,
      baseBranch: 'bad branch',
    });
    expect(error).toBeDefined();
    expect(error.message).toContain('valid git branch');
  });
});
