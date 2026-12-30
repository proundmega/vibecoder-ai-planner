const {
  normalizeScopePath,
  validateWriteScope,
  matchesScope,
  scopesOverlap,
  taskScopesOverlap,
  findOverlappingScopes,
  validateDiffWithinScope,
  classifyPaths,
  detectDiffOverlap,
} = require('../services/WorkConflictService');

describe('fg-40 WorkConflictService', () => {
  test('FR6 normalizes repository-relative scopes and rejects escapes', () => {
    expect(() => normalizeScopePath('./backend//src/../src/App.js')).toThrow();
    expect(normalizeScopePath('backend\\src\\app.js')).toBe('backend/src/app.js');
    expect(normalizeScopePath('./backend/src/*.js')).toBe('backend/src/*.js');
    for (const bad of ['', '/etc/passwd', '../outside', 'backend/../secret', 'C:/windows', '~/.ssh/id_rsa', '.git/config', 'a\u0000b']) {
      expect(() => normalizeScopePath(bad)).toThrow();
    }
    expect(() => validateWriteScope('backend/**')).toThrow();
    expect(() => validateWriteScope(Array.from({ length: 65 }, (_, i) => `f${i}`))).toThrow();
  });

  test('FR6 globs and directory scopes match repository paths', () => {
    expect(matchesScope('backend/src/**', 'backend/src/a/b.js')).toBe(true);
    expect(matchesScope('backend/src/*.js', 'backend/src/a.js')).toBe(true);
    expect(matchesScope('backend/src/*.js', 'backend/src/nested/a.js')).toBe(false);
    expect(matchesScope('backend/src', 'backend/src/a.js')).toBe(true);
    expect(matchesScope('backend/src', 'backend/src2/a.js')).toBe(false);
    expect(matchesScope('**/*.md', 'docs/readme.md')).toBe(true);
  });

  test('FR6 scope overlap serialization logic', () => {
    expect(scopesOverlap('backend/src/**', 'backend/src/auth.js')).toBe(true);
    expect(scopesOverlap('backend/src/*.js', 'backend/src/nested/*.js')).toBe(false);
    expect(scopesOverlap('backend/**', 'frontend/**')).toBe(false);
    expect(scopesOverlap('**', 'backend/src/a.js')).toBe(true);
    expect(taskScopesOverlap(
      { writeScope: ['backend/src/**'] },
      { write_scope: ['backend/src/auth.js'] }
    )).toBe(true);
    expect(findOverlappingScopes(
      { id: 'a', writeScope: ['backend/src/**'] },
      [
        { id: 'b', write_scope: ['frontend/src/**'] },
        { id: 'c', write_scope: ['backend/src/x.js'] },
        { id: 'd', write_scope: ['backend/src/**'] },
      ]
    )).toEqual(['c', 'd']);
  });

  test('FR6/FR7 actual worker diff must stay within declared scope', () => {
    expect(validateDiffWithinScope(
      ['backend/src/a.js'], ['backend/src/**']
    ).ok).toBe(true);
    const outside = validateDiffWithinScope(
      ['backend/src/a.js', 'frontend/src/b.js'], ['backend/src/**']
    );
    expect(outside.ok).toBe(false);
    expect(outside.outside).toEqual(['frontend/src/b.js']);
    expect(() => validateDiffWithinScope(['../escape'], ['backend/**'])).toThrow();
  });

  test('FR9 classifies baseline and project deny paths for human approval', () => {
    const baseline = classifyPaths(['backend/src/migrations/001.sql', 'docs/a.md'], ['docs/**']);
    expect(baseline.requiresApproval).toBe(true);
    expect(baseline.deniedPaths).toContain('backend/src/migrations/001.sql');
    expect(baseline.deniedPaths).toContain('docs/a.md');
    const safe = classifyPaths(['frontend/src/App.vue'], []);
    expect(safe.requiresApproval).toBe(false);
  });

  test('FR6 runtime diff overlap detection compares sibling diffs', () => {
    const overlap = detectDiffOverlap({
      taskId: 'a',
      diffPaths: ['backend/src/shared.js'],
      otherTasks: [
        { id: 'b', diffPaths: ['backend/src/shared.js'] },
        { id: 'c', diffPaths: ['frontend/src/App.vue'] },
      ],
    });
    expect(overlap.hasConflict).toBe(true);
    expect(overlap.conflicts[0].otherTaskId).toBe('b');
    expect(detectDiffOverlap({
      taskId: 'a',
      diffPaths: ['backend/src/a.js'],
      otherTasks: [{ id: 'b', diffPaths: ['backend/src/b.js'] }],
    }).hasConflict).toBe(false);
  });
});
