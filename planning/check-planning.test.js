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

function suiteWithResults({ id = 'fg-920', status = 'done', pr = '1', extra = '' } = {}) {
  const suite = lightSuite({ id, status, pr, zero: extra });
  suite['03_ARCHITECT_IMPLEMENTATION.md'] = [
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
    '| 2026-12-09 | abc123 | 1/1 | pass |',
    '',
  ].join('\n');
  return suite;
}

test('FR1 an active done suite fails; a DONE suite passes', () => {
  const { root } = makeTree({
    'fg-920-active-done': suiteWithResults({ id: 'fg-920' }),
    'DONE/fg-921-moved-done': suiteWithResults({ id: 'fg-921' }),
  });

  const result = run(root);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /fg-920-active-done: status is done but the suite is not under planning\/DONE\//);
  assert.doesNotMatch(result.stderr, /fg-921-moved-done/);
});

test('FR3 retired wording fails in a started suite and passes in examples, planned suites and DONE', () => {
  const started = lightSuite({ id: 'fg-922', zero: 'This uses a small model.' });
  const quoted = lightSuite({
    id: 'fg-923',
    zero: ['Prose `small model` and:', '', '```', '7B model', '```'].join('\n'),
  });
  const planned = lightSuite({ id: 'fg-924', status: 'planned', zero: 'Target model: 14B' });
  const { root } = makeTree({
    'fg-922-started': started,
    'fg-923-quoted': quoted,
    'fg-924-planned': planned,
    'DONE/fg-925-old': { '00_ARCHITECT_CHECKLIST.md': '# Old\n\nIPEE with a small model\n' },
  });

  const result = run(root);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /fg-922-started: 00_ARCHITECT_CHECKLIST\.md:\d+: retired wording "small model"/);
  assert.doesNotMatch(result.stderr, /fg-923-quoted/);
  assert.doesNotMatch(result.stderr, /fg-924-planned/);
  assert.doesNotMatch(result.stderr, /fg-925-old/);
});

test('FR3 retired wording in a root template fails', () => {
  const { root } = makeTree({ 'fg-926-planned': lightSuite({ id: 'fg-926', status: 'planned' }) });
  write(path.join(root, '00_ARCHITECT_CHECKLIST.md'), '# 00 template\n\nRuns on a 7B model.\n');

  const result = run(root);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /planning\/00_ARCHITECT_CHECKLIST\.md:\d+: retired wording "7B"/);
});

test('FR4 a migrated planned suite with a legacy Status line fails', () => {
  const suite = lightSuite({ status: 'planned', zero: '**Status**: planned' });
  const { root } = makeTree({ 'fg-927-legacy-status': suite });

  const result = run(root);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /fg-927-legacy-status: 00_ARCHITECT_CHECKLIST\.md:\d+: legacy Status line/);
});

test('FR4 a DONE legacy suite with a Status line passes', () => {
  const { root } = makeTree({
    'fg-928-planned': lightSuite({ id: 'fg-928', status: 'planned' }),
    'DONE/fg-929-legacy': { '00_ARCHITECT_CHECKLIST.md': '# Old\n\n**Status**: done\n' },
  });

  const result = run(root);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Planning check passed/);
});

test('FR5 an index label that contradicts 00 fails', () => {
  const suite = lightSuite({ id: 'fg-930', status: 'planned' });
  const { repo, root } = makeTree({ 'fg-930-planned': suite });
  write(path.join(repo, 'PENDING.txt'), '| **fg-930** | `fg-930-planned` | P2 | none | **Merged (#1)** |\n');
  write(path.join(root, 'HARNESS_ROADMAP.md'), '| fg-930 | `fg-930-planned` | Merged (#1) | x | |\n');

  const result = run(root);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /PENDING\.txt marks fg-930 as "Merged \(#1\)" but 00 is planned/);
  assert.match(result.stderr, /HARNESS_ROADMAP\.md marks fg-930 as "Merged \(#1\)" but 00 is planned/);
});

test('FR5 a DONE/ path row for an active suite fails', () => {
  const suite = lightSuite({ id: 'fg-931', status: 'planned' });
  const { repo, root } = makeTree({ 'fg-931-planned': suite });
  write(path.join(repo, 'PENDING.txt'), '| **fg-931** | `DONE/fg-931-planned` | P2 | none | Planned |\n');
  write(path.join(root, 'HARNESS_ROADMAP.md'), '| fg-931 | `DONE/fg-931-planned` | Planned | x | |\n');

  const result = run(root);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /is under DONE\/ while 00 is planned/);
});

test('FR5 a suite with no index row is reported, not fatal', () => {
  const suite = lightSuite({ id: 'fg-932', status: 'planned' });
  const { root } = makeTree({ 'fg-932-planned': suite });

  const result = run(root);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /1 migrated suite\(s\) without an index row: fg-932-planned has no index row in PENDING\.txt or HARNESS_ROADMAP\.md/);
});

test('FR5 stacked emphasis rows are matched and still label-checked', () => {
  const suite = lightSuite({ id: 'fg-933', status: 'in_progress', pr: '174' });
  const { repo, root } = makeTree({ 'fg-933-in-progress': suite });
  write(
    path.join(repo, 'PENDING.txt'),
    '| ~~**fg-933**~~ | `fg-933-in-progress` | P1 | none | **Merged (#174, #175)** |\n'
  );
  write(
    path.join(root, 'HARNESS_ROADMAP.md'),
    '| fg-933 | `fg-933-in-progress` | **Merged (#174, #175)** | x | |\n'
  );

  const result = run(root);

  assert.equal(result.status, 1, result.stdout);
  assert.doesNotMatch(result.stdout, /has no index row/);
  assert.match(result.stderr, /PENDING\.txt marks fg-933 as "Merged \(#174, #175\)" but 00 is in_progress/);
  assert.match(result.stderr, /HARNESS_ROADMAP\.md marks fg-933 as "Merged \(#174, #175\)" but 00 is in_progress/);
});

test('FR5 cross-status labels fail: in_review vs Merged, in_progress vs In review, planned vs In progress', () => {
  const { repo, root } = makeTree({
    'fg-934-review': lightSuite({ id: 'fg-934', status: 'in_review', pr: '1' }),
    'fg-935-progress': lightSuite({ id: 'fg-935', status: 'in_progress', pr: '2' }),
    'fg-936-planned': lightSuite({ id: 'fg-936', status: 'planned' }),
  });
  write(
    path.join(repo, 'PENDING.txt'),
    [
      '| **fg-934** | `fg-934-review` | P2 | none | **Merged (#1)** |',
      '| **fg-935** | `fg-935-progress` | P2 | none | **In review (#2)** |',
      '| **fg-936** | `fg-936-planned` | P2 | none | **In progress** |',
      '',
    ].join('\n')
  );
  write(
    path.join(root, 'HARNESS_ROADMAP.md'),
    [
      '| fg-934 | `fg-934-review` | Merged (#1) | x | |',
      '| fg-935 | `fg-935-progress` | In review (#2) | x | |',
      '| fg-936 | `fg-936-planned` | In progress | x | |',
      '',
    ].join('\n')
  );

  const result = run(root);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /marks fg-934 as "Merged \(#1\)" but 00 is in_review/);
  assert.match(result.stderr, /marks fg-935 as "In review \(#2\)" but 00 is in_progress/);
  assert.match(result.stderr, /marks fg-936 as "In progress" but 00 is planned/);
});

test('FR3 retired plurals are rejected', () => {
  const suite = lightSuite({ id: 'fg-937', zero: 'Small models and target models are retired.' });
  const { root } = makeTree({ 'fg-937-started': suite });

  const result = run(root);

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /retired wording "Small models"/);
  assert.match(result.stderr, /retired wording "target models"/);
});

test('FR5 a multi-slice in-progress row stays valid', () => {
  const suite = lightSuite({ id: 'fg-938', status: 'in_progress', pr: '1' });
  const { repo, root } = makeTree({ 'fg-938-progress': suite });
  write(
    path.join(repo, 'PENDING.txt'),
    '| **fg-938** | `fg-938-progress` | P2 | none | **Slices 1-2 merged (#1, #2); slice 3 in progress** |\n'
  );
  write(
    path.join(root, 'HARNESS_ROADMAP.md'),
    '| fg-938 | `fg-938-progress` | Slices 1-2 merged (#1, #2); slice 3 in progress | x | |\n'
  );

  const result = run(root);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Planning check passed/);
});

test('FR5 a status word in the description is not treated as the row label', () => {
  const suite = lightSuite({ id: 'fg-939', status: 'planned' });
  const { repo, root } = makeTree({ 'fg-939-planned': suite });
  write(
    path.join(repo, 'PENDING.txt'),
    '| **fg-939** | `fg-939-planned` | P2 | none | Complete the migration in a later slice; generated output was Merged (#9) years ago. |\n'
  );
  write(path.join(root, 'HARNESS_ROADMAP.md'), '| fg-939 | `fg-939-planned` | Planned | x | |\n');

  const result = run(root);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Planning check passed/);
});
