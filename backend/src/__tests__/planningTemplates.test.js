const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SCRIPT = path.resolve(__dirname, '../../../planning/check-templates.js');
const CHECK_SUITES = path.resolve(__dirname, '../../../planning/check-planning.js');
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

  it('fails when the light 00 assumptions section is removed', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'planning-templates-'));
    try {
      copyTemplates(root);
      const file = path.join(root, 'lightweight', '00_ARCHITECT_CHECKLIST.md');
      const text = fs.readFileSync(file, 'utf8').replace('## Assumptions', '## Removed');
      fs.writeFileSync(file, text);
      expect(() => run(root)).toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('does not accept a heading mentioned only in prose', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'planning-templates-'));
    try {
      copyTemplates(root);
      const file = path.join(root, 'lightweight', '03_ARCHITECT_IMPLEMENTATION.md');
      const text = fs
        .readFileSync(file, 'utf8')
        .replace('## Review record', 'A prose mention of ## Review record');
      fs.writeFileSync(file, text);
      expect(() => run(root)).toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('planning suite metadata', () => {
  function suiteRoot({
    template = 'light',
    requirement = false,
    design = false,
    matrix = 'FR1',
    assumptions = true,
    changeImpact = 'n/a — fixture.',
    fenced = false,
  } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'planning-suites-'));
    const planning = path.join(root, 'planning');
    const dir = path.join(planning, 'fg-99-test');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(root, 'PENDING.txt'), '');
    fs.writeFileSync(path.join(planning, 'HARNESS_ROADMAP.md'), '');

    const assumptionsSection = assumptions
      ? `## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | x | y | z |

`
      : '';
    const changeImpactSection = changeImpact === null
      ? ''
      : `## Change impact

${changeImpact}

`;
    const fencedSection = fenced
      ? '```md\n| FR2 | example | not a requirement |\n```\n\n'
      : '';

    fs.writeFileSync(
      path.join(dir, '00_ARCHITECT_CHECKLIST.md'),
      `---
id: "fg-99"
title: "Fixture"
status: planned
template: ${template}
risk: low
---

# 00 — Fixture

## Requirements

| ID | Requirement | Acceptance |
|---|---|---|
| FR1 | x | y |

${fencedSection}${assumptionsSection}${changeImpactSection}## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | none | self | Tooling | none | open |
`
    );
    fs.writeFileSync(
      path.join(dir, '03_ARCHITECT_IMPLEMENTATION.md'),
      `# 03 — Implementation

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| ${matrix} | unit | test.js | case | cmd |
`
    );
    if (requirement) {
      fs.writeFileSync(
        path.join(dir, '01_ARCHITECT_REQUIREMENT.md'),
        '# 01 — Requirement\n\n| ID | Requirement | Acceptance |\n|---|---|---|\n| FR1 | x | y |\n'
      );
    }
    if (design) {
      fs.writeFileSync(path.join(dir, '02_ARCHITECT_DESIGN.md'), '# 02 — Design\n');
    }
    return { root, planning };
  }

  function runSuites(planning) {
    return execFileSync(process.execPath, [CHECK_SUITES], {
      encoding: 'utf8',
      timeout: 10000,
      env: { ...process.env, PLANNING_ROOT: planning },
    });
  }

  function duplicateError(planning) {
    try {
      runSuites(planning);
    } catch (error) {
      return error;
    }
    throw new Error('expected a duplicate-id failure');
  }

  function copySuite(planning, target) {
    fs.cpSync(path.join(planning, 'fg-99-test'), target, { recursive: true });
  }

  it('passes a light suite with requirements, assumptions, change impact and matrix coverage', () => {
    const { root, planning } = suiteRoot();
    try {
      expect(runSuites(planning)).toContain('Planning check passed');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails a light suite without assumptions', () => {
    const { root, planning } = suiteRoot({ assumptions: false });
    try {
      expect(() => runSuites(planning)).toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails a light suite with an empty change impact', () => {
    const { root, planning } = suiteRoot({ changeImpact: '' });
    try {
      expect(() => runSuites(planning)).toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('passes a full suite with 01 and 02', () => {
    const { root, planning } = suiteRoot({ template: 'full', requirement: true, design: true });
    try {
      expect(runSuites(planning)).toContain('Planning check passed');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails a full suite without 01', () => {
    const { root, planning } = suiteRoot({ template: 'full', design: true });
    try {
      expect(() => runSuites(planning)).toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails a full suite without 02', () => {
    const { root, planning } = suiteRoot({ template: 'full', requirement: true });
    try {
      expect(() => runSuites(planning)).toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails a light suite that includes 01', () => {
    const { root, planning } = suiteRoot({ requirement: true });
    try {
      expect(() => runSuites(planning)).toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('ignores requirement-like examples in fenced code', () => {
    const { root, planning } = suiteRoot({ fenced: true });
    try {
      expect(runSuites(planning)).toContain('Planning check passed');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails when two active suites share an id', () => {
    const { root, planning } = suiteRoot();
    try {
      copySuite(planning, path.join(planning, 'fg-99-copy'));
      const error = duplicateError(planning);
      expect(error.stderr || error.message).toContain('duplicate suite id fg-99');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails when an active suite duplicates a DONE suite id', () => {
    const { root, planning } = suiteRoot();
    try {
      const done = path.join(planning, 'DONE');
      fs.mkdirSync(done, { recursive: true });
      copySuite(planning, path.join(done, 'fg-99-copy'));
      const error = duplicateError(planning);
      expect(error.stderr || error.message).toContain('duplicate suite id fg-99');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails a light suite with no matrix row for its requirement', () => {
    const { root, planning } = suiteRoot({ matrix: 'FR2' });
    try {
      expect(() => runSuites(planning)).toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
