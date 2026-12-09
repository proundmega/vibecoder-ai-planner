const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const planningRoot = __dirname;

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function lightSuite({
  id = 'fg-901',
  status = 'in_progress',
  pr = 'null',
  zero = '',
  implementation = '',
} = {}) {
  return {
    '00_ARCHITECT_CHECKLIST.md': [
      '---',
      `id: "${id}"`,
      `status: ${status}`,
      `pr: ${pr}`,
      'template: light',
      'risk: "low"',
      '---',
      '',
      `# 00 — Fixture (${id})`,
      '',
      '## Why',
      '',
      'Fixture.',
      '',
      '## Requirements',
      '',
      '| ID | Requirement | Acceptance |',
      '|---|---|---|',
      '| FR1 | One | A |',
      '',
      '## Assumptions',
      '',
      '| ID | Assumption |',
      '|---|---|',
      '| A1 | ok |',
      '',
      '## Change impact',
      '',
      'None.',
      '',
      '## Status evidence',
      '',
      '| Claim | Evidence | Checked |',
      '|---|---|---|',
      '| Plan merged | pending | ☐ |',
      '',
      '## Deferred register (canonical)',
      '',
      '| ID | Item | Source | Category | Follow-up | State |',
      '|---|---|---|---|---|---|',
      '| D1 | Example | self | Tooling | none | open |',
      '',
      zero,
    ].join('\n'),
    '03_ARCHITECT_IMPLEMENTATION.md': [
      `# 03 — Fixture (${id})`,
      '',
      '## Verification matrix (canonical)',
      '',
      '| Req | Layer | Test file | Test case | Command |',
      '|---|---|---|---|---|',
      '| FR1 | unit | `x.test.js` | case | `node --test` |',
      '',
      '## Results',
      '',
      '| Date | Commit | Suites | Outcome |',
      '|---|---|---|---|',
      '| — | — | — | Not run |',
      '',
      implementation,
    ].join('\n'),
  };
}

function makeTree(suites = {}) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'fg49-'));
  const root = path.join(repo, 'planning');
  fs.mkdirSync(root, { recursive: true });
  write(path.join(repo, 'PENDING.txt'), '');
  write(path.join(root, 'HARNESS_ROADMAP.md'), '');
  for (const [name, files] of Object.entries(suites)) {
    for (const [file, text] of Object.entries(files)) {
      write(path.join(root, name, file), text);
    }
  }
  return { repo, root };
}

function run(root) {
  return spawnSync(
    process.execPath,
    [path.join(planningRoot, 'check-planning.js')],
    {
      cwd: planningRoot,
      encoding: 'utf8',
      env: { ...process.env, PLANNING_ROOT: root },
    }
  );
}

test('FR5 repository self-check exits 0', () => {
  const result = spawnSync(
    process.execPath,
    [path.join(planningRoot, 'check-planning.js')],
    { cwd: planningRoot, encoding: 'utf8' }
  );

  assert.equal(
    result.status,
    0,
    `checker failed:\n${result.stdout}\n${result.stderr}`
  );
  assert.match(result.stdout, /Planning check passed/);
});

test('FR1 an in-progress suite with an unresolved placeholder fails', () => {
  const suite = lightSuite({ zero: 'Release date: {{DATE}}' });
  const { root } = makeTree({ 'fg-901-started': suite });

  const result = run(root);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /fg-901-started: 00_ARCHITECT_CHECKLIST\.md:\d+/);
  assert.match(result.stderr, /\{\{DATE\}\}/);
});

test('FR1 a planned suite may keep template placeholders', () => {
  const suite = lightSuite({ status: 'planned', zero: 'Release date: {{DATE}}' });
  const { root } = makeTree({ 'fg-902-planned': suite });

  const result = run(root);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Planning check passed/);
});

test('FR2 output carries the suite, file, line and token', () => {
  const suite = lightSuite({ zero: '\n\nOwner: {{OWNER}}' });
  const { root } = makeTree({ 'fg-903-started': suite });

  const result = run(root);
  const line = result.stderr.match(/fg-903-started: 00_ARCHITECT_CHECKLIST\.md:(\d+)/);

  assert.equal(result.status, 1, result.stdout);
  assert.ok(line);
  assert.match(result.stderr, new RegExp(`00_ARCHITECT_CHECKLIST\\.md:${line[1]}: unresolved placeholder \\{\\{OWNER\\}\\}`));
});

test('FR3 DONE, archived and lightweight suites are exempt; legacy suites are reported', () => {
  const { root } = makeTree({
    'DONE/fg-904-done': { '00_ARCHITECT_CHECKLIST.md': '# {{DATE}}\n' },
    'archived/fg-905-archived': { '00_ARCHITECT_CHECKLIST.md': '# {{DATE}}\n' },
    'lightweight/fg-906-light': { '00_ARCHITECT_CHECKLIST.md': '# {{DATE}}\n' },
    'bp-98-legacy': { '00_ARCHITECT_CHECKLIST.md': '# Legacy {{DATE}}\n' },
  });

  const result = run(root);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /1 legacy suite\(s\) skipped by the placeholder scan/);
});

test('FR4 a placeholder in an optional 04 fails', () => {
  const suite = lightSuite();
  suite['04_SPECIFICATION.md'] = '# 04\n\nDue {{DATE}}\n';
  const { root } = makeTree({ 'fg-907-started': suite });

  const result = run(root);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /04_SPECIFICATION\.md:\d+: unresolved placeholder \{\{DATE\}\}/);
});

test('FR4 fenced, inline and Results placeholders are ignored', () => {
  const suite = lightSuite({
    zero: [
      'Example:',
      '',
      '```',
      '{{DATE}}',
      '```',
      '',
      '````',
      '```',
      '{{AFTER_INNER_FENCE}}',
      '````',
      '',
      'Inline `{{DATE}}` and ``{{OWNER}}`` examples.',
    ].join('\n'),
    implementation: '| {{DATE}} | {{SHA}} | {{COUNT}} | {{OUTCOME}} |',
  });
  suite['06_EXTRA.md'] = '# 06\n\nIgnored {{DATE}}\n';
  const { root } = makeTree({ 'fg-908-started': suite });

  const result = run(root);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Planning check passed/);
});

test('FR4 a placeholder in an optional 05 fails', () => {
  const suite = lightSuite();
  suite['05_RUNBOOK.md'] = '# 05\n\nRollback on {{DATE}}\n';
  const { root } = makeTree({ 'fg-910-started': suite });

  const result = run(root);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /05_RUNBOOK\.md:\d+: unresolved placeholder \{\{DATE\}\}/);
});

test('FR1 deferred and cancelled suites are exempt', () => {
  const deferred = lightSuite({ id: 'fg-911', status: 'deferred', zero: '{{DATE}}' });
  const cancelled = lightSuite({ id: 'fg-912', status: 'cancelled', zero: '{{DATE}}' });
  const { root } = makeTree({
    'fg-911-deferred': deferred,
    'fg-912-cancelled': cancelled,
  });

  const result = run(root);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Planning check passed/);
});

test('NFR1 repeated runs are deterministic and offline', () => {
  const suite = lightSuite({ zero: 'Release date: {{DATE}}' });
  const { root } = makeTree({ 'fg-909-started': suite });

  const first = run(root);
  const second = run(root);

  assert.equal(first.status, second.status);
  assert.equal(first.stdout, second.stdout);
  assert.equal(first.stderr, second.stderr);
});
