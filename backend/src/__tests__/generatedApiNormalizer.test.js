const fs = require('fs');
const path = require('path');
const {
  normalizeGeneratedText,
  normalizeDirectory,
} = require('../../../frontend/scripts/normalize-generated-api.cjs');

const GENERATED_ROOT = path.join(__dirname, '../../../frontend/src/api/generated');

function generatedFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(dir, entry.name);
    return entry.isDirectory() ? generatedFiles(target) : entry.isFile() ? [target] : [];
  });
}

describe('generated API normalizer', () => {
  test('removes trailing blank lines while preserving internal blank lines and one final newline', () => {
    expect(normalizeGeneratedText('a\n\nb\n\n\n')).toBe('a\n\nb\n');
    expect(normalizeGeneratedText('a\r\nb\r\n')).toBe('a\nb\n');
    expect(normalizeGeneratedText('\n\n')).toBe('\n');
  });

  test('normalizes files in place and reports only changed files', () => {
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'generated-normalize-'));
    try {
      fs.mkdirSync(path.join(dir, 'nested'));
      fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 1;\n\n');
      fs.writeFileSync(path.join(dir, 'nested/b.ts'), 'export const b = 1;\n');
      expect(normalizeDirectory(dir)).toBe(1);
      expect(fs.readFileSync(path.join(dir, 'a.ts'), 'utf8')).toBe('export const a = 1;\n');
      expect(fs.readFileSync(path.join(dir, 'nested/b.ts'), 'utf8')).toBe('export const b = 1;\n');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('checked-in generated API artifacts do not end with a blank line', () => {
    const offenders = generatedFiles(GENERATED_ROOT)
      .filter((file) => /\r?\n[ \t]*\r?\n$/.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(GENERATED_ROOT, file));
    expect(offenders).toEqual([]);
  });
});
