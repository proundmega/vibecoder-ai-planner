const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SCRIPT = path.resolve(__dirname, '../../../planning/check-templates.js');
const TEMPLATES = path.resolve(__dirname, '../../../planning');

function run(root = '') {
  return execFileSync(process.execPath, [SCRIPT], {
    encoding: 'utf8',
    timeout: 10000,
    env: { ...process.env, TEMPLATES_ROOT: root },
  });
}

function copyTemplates(root) {
  fs.mkdirSync(path.join(root, 'lightweight'), { recursive: true });
  for (const file of [
    '00_ARCHITECT_CHECKLIST.md',
    '01_ARCHITECT_REQUIREMENT.md',
    '02_ARCHITECT_DESIGN.md',
    '03_ARCHITECT_IMPLEMENTATION.md',
    '04_SPECIFICATION.md',
    '05_RUNBOOK.md',
  ]) {
    fs.copyFileSync(path.join(TEMPLATES, file), path.join(root, file));
  }
  for (const file of ['00_ARCHITECT_CHECKLIST.md', '03_ARCHITECT_IMPLEMENTATION.md']) {
    fs.copyFileSync(
      path.join(TEMPLATES, 'lightweight', file),
      path.join(root, 'lightweight', file)
    );
  }
}

describe('planning template check', () => {
  it('passes on the current templates', () => {
    expect(run()).toContain('Planning template check passed');
  });

  it('fails when a template exceeds its line cap', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'planning-templates-'));
    try {
      copyTemplates(root);
      fs.appendFileSync(path.join(root, '00_ARCHITECT_CHECKLIST.md'), '\n'.repeat(200));
      expect(() => run(root)).toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails when a required section is removed', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'planning-templates-'));
    try {
      copyTemplates(root);
      const file = path.join(root, 'lightweight', '03_ARCHITECT_IMPLEMENTATION.md');
      fs.writeFileSync(file, '# 03\n\nNo matrix here.\n');
      expect(() => run(root)).toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
