/*
 * fg-48: fixture-driven tests for the deterministic planning claim checker.
 * Run with `node --test planning/check-claims.test.js`.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { checkClaims } = require('./check-claims');

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function suiteFiles({
  id = 'fg-901',
  status = 'done',
  pr = '123',
  requirements = '| FR1 | Requirement one | Acceptance one |',
  matrix = '| FR1 | unit | `x.test.js` | case | `node --test` |',
  results = '| 2026-12-07 | `abc1234` | 1 suite | green |',
  evidence = [
    '| Claim | Evidence | Checked |',
    '|---|---|---|',
    '| Plan merged | PR #99 | ☑ |',
    '| Implementation merged | PR #123 | ☑ |',
    '| Verification results | `03` | ☑ |',
  ].join('\n'),
  deferred = [
    '| ID | Item | Source | Category | Follow-up | State |',
    '|---|---|---|---|---|---|',
    '| D1 | Example | self | Tooling | follow-up | open |',
  ].join('\n'),
  extraZero = '',
  extraImplementation = '',
} = {}) {
  return {
    zero: [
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
      '## Requirements',
      '',
      '| ID | Requirement | Acceptance |',
      '|---|---|---|',
      requirements,
      '',
      '## Status evidence',
      '',
      evidence,
      '',
      '## Deferred register (canonical)',
      '',
      deferred,
      extraZero,
    ].join('\n'),
    implementation: [
      `# 03 — Fixture (${id})`,
      '',
      '## Verification matrix (canonical)',
      '',
      '| Req | Layer | Test file | Test case | Command |',
      '|---|---|---|---|---|',
      matrix,
      '',
      '## Results',
      '',
      '| Date | Commit | Suites | Outcome |',
      '|---|---|---|---|',
      results,
      extraImplementation,
    ].join('\n'),
  };
}

function makeTree({ suites = [], pending = '', roadmap = '' } = {}) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'fg48-'));
  const root = path.join(repo, 'planning');
  fs.mkdirSync(root, { recursive: true });
  write(path.join(repo, 'PENDING.txt'), pending);
  write(path.join(root, 'HARNESS_ROADMAP.md'), roadmap);
  for (const { name, files } of suites) {
    const dir = path.join(root, name);
    write(path.join(dir, '00_ARCHITECT_CHECKLIST.md'), files.zero);
    if (files.implementation !== null) {
      write(path.join(dir, '03_ARCHITECT_IMPLEMENTATION.md'), files.implementation);
    }
  }
  return { repo, root };
}

function run(options) {
  return checkClaims({ root: options.root, repoRoot: options.repo, ...options });
}

function rules(report, severity) {
  return report.results
    .filter((result) => !severity || result.severity === severity)
    .map((result) => result.rule);
}

test('FR1 parses all canonical inputs and reports a missing implementation', () => {
  const files = suiteFiles();
  const { repo, root } = makeTree({
    suites: [{ name: 'fg-901-good', files: { ...files, implementation: null } }],
    pending: '| **fg-901** | `fg-901-good` | P2 | — | **Merged (#123)** |\n',
    roadmap: '| fg-901 | `fg-901-good` | Merged (#123) | focus | — |\n',
  });
  const report = run({ root, repo });
  assert.equal(report.ok, false);
  assert.ok(report.failures.some((result) => result.file.endsWith('03_ARCHITECT_IMPLEMENTATION.md')));
});

test('FR2 done requires a PR and dated results', () => {
  const missingPr = suiteFiles({ pr: 'null' });
  const missingResults = suiteFiles({ id: 'fg-902', results: '| — | — | — | — |' });
  const { repo, root } = makeTree({
    suites: [
      { name: 'fg-901-a', files: missingPr },
      { name: 'fg-902-b', files: missingResults },
    ],
  });
  const report = run({ root, repo });
  assert.ok(rules(report).includes('C1'));
  assert.ok(report.failures.some((result) => /Results/.test(result.message)));
});

test('FR2 planned and deferred suites may not claim an implementation', () => {
  const planned = suiteFiles({ id: 'fg-903', status: 'planned', pr: 'null' });
  const deferred = suiteFiles({
    id: 'fg-904',
    status: 'deferred',
    pr: 'null',
    extraZero: '\nImplementation is merged.\n',
  });
  const { repo, root } = makeTree({
    suites: [
      { name: 'fg-903-a', files: planned },
      { name: 'fg-904-b', files: deferred },
    ],
  });
  const report = run({ root, repo });
  assert.ok(report.failures.some((result) => result.rule === 'C2'));
});

test('FR2 in_review requires a PR', () => {
  const files = suiteFiles({ status: 'in_review', pr: 'null' });
  const { repo, root } = makeTree({ suites: [{ name: 'fg-905-a', files }] });
  const report = run({ root, repo });
  assert.ok(report.failures.some((result) => result.rule === 'C3'));
});

test('FR3 checked evidence may not be pending; unknown syntax warns', () => {
  const pending = suiteFiles({
    evidence: [
      '| Claim | Evidence | Checked |',
      '|---|---|---|',
      '| Implementation merged | pending | ☑ |',
    ].join('\n'),
  });
  const unknown = suiteFiles({
    id: 'fg-906',
    evidence: [
      '| Claim | Evidence | Checked |',
      '|---|---|---|',
      '| Plan merged | something odd | ☑ |',
    ].join('\n'),
  });
  const { repo, root } = makeTree({
    suites: [
      { name: 'fg-905-a', files: pending },
      { name: 'fg-906-b', files: unknown },
    ],
  });
  const report = run({ root, repo });
  assert.ok(report.failures.some((result) => result.rule === 'C6'));
  assert.ok(report.warnings.some((result) => result.rule === 'C9'));
});

test('FR4 index labels must match the suite status', () => {
  const planned = suiteFiles({ id: 'fg-907', status: 'planned', pr: 'null' });
  const done = suiteFiles({ id: 'fg-908' });
  const { repo, root } = makeTree({
    suites: [
      { name: 'fg-907-a', files: planned },
      { name: 'fg-908-b', files: done },
    ],
    pending: [
      '| **fg-907** | `fg-907-a` | P2 | — | **Merged (#12)** |',
      '| **fg-908** | `fg-908-b` | P2 | — | **Plan merged (#13)** |',
    ].join('\n'),
  });
  const report = run({ root, repo });
  assert.equal(report.failures.filter((result) => result.rule === 'C5').length, 2);
});

test('FR5 missing and duplicate matrix rows are reported', () => {
  const missing = suiteFiles({
    requirements: '| FR1 | One | A |\n| FR2 | Two | B |',
  });
  const duplicate = suiteFiles({ id: 'fg-909', matrix: '| FR1 | a | b | c | d |\n| FR1 | e | f | g | h |' });
  const { repo, root } = makeTree({
    suites: [
      { name: 'fg-901-a', files: missing },
      { name: 'fg-909-b', files: duplicate },
    ],
  });
  const report = run({ root, repo });
  assert.ok(report.failures.some((result) => result.rule === 'C4'));
  assert.ok(report.warnings.some((result) => result.rule === 'C12'));
});

test('C2 planned suite may not claim an implementation in Status evidence', () => {
  const files = suiteFiles({
    id: 'fg-911',
    status: 'planned',
    pr: 'null',
    evidence: [
      '| Claim | Evidence | Checked |',
      '|---|---|---|',
      '| Implementation merged | PR #123 | ☑ |',
    ].join('\n'),
  });
  const { repo, root } = makeTree({ suites: [{ name: 'fg-911-a', files }] });
  const report = run({ root, repo });
  assert.equal(report.ok, false);
  assert.ok(report.failures.some((result) => result.rule === 'C2'));
});

test('C2 a planned suite may keep a pending implementation row', () => {
  const files = suiteFiles({
    id: 'fg-915',
    status: 'planned',
    pr: 'null',
    evidence: [
      '| Claim | Evidence | Checked |',
      '|---|---|---|',
      '| Implementation merged | pending | ☐ |',
    ].join('\n'),
  });
  const { repo, root } = makeTree({ suites: [{ name: 'fg-915-a', files }] });
  const report = run({ root, repo });
  assert.equal(report.ok, true);
});

test('C5 done rows must say Merged, including in pending', () => {
  const files = suiteFiles({ id: 'fg-912' });
  const { repo, root } = makeTree({
    suites: [{ name: 'fg-912-a', files }],
    pending: '| **fg-912** | `fg-912-a` | P2 | — | **In review (#123)** |\n',
  });
  const report = run({ root, repo });
  assert.ok(report.failures.some((result) => result.rule === 'C5'));
});

test('C5 planned rows reject Merged with a commit and In review', () => {
  const merged = suiteFiles({ id: 'fg-913', status: 'planned', pr: 'null' });
  const started = suiteFiles({ id: 'fg-914', status: 'planned', pr: 'null' });
  const { repo, root } = makeTree({
    suites: [
      { name: 'fg-913-a', files: merged },
      { name: 'fg-914-b', files: started },
    ],
    roadmap: [
      '| fg-913 | `fg-913-a` | Merged (#465, `d6772073`) | focus | — |',
      '| fg-914 | `fg-914-b` | In review (#123) | focus | — |',
    ].join('\n'),
  });
  const report = run({ root, repo });
  assert.equal(report.failures.filter((result) => result.rule === 'C5').length, 2);
});

test('C6 an incomplete Status evidence row fails', () => {
  const files = suiteFiles({
    evidence: [
      '| Claim | Evidence | Checked |',
      '|---|---|---|',
      '| Implementation merged | PR #123 |',
    ].join('\n'),
  });
  const { repo, root } = makeTree({ suites: [{ name: 'fg-901-a', files }] });
  const report = run({ root, repo });
  assert.equal(report.ok, false);
  assert.ok(report.failures.some((result) => result.rule === 'C6'));
});

test('C6 empty-first-cell and all-empty Status evidence rows fail', () => {
  const files = suiteFiles({
    evidence: [
      '| Claim | Evidence | Checked |',
      '|---|---|---|',
      '| | PR #123 | ☑ |',
      '| | | |',
    ].join('\n'),
  });
  const { repo, root } = makeTree({ suites: [{ name: 'fg-901-a', files }] });
  const report = run({ root, repo });
  assert.equal(report.ok, false);
  assert.equal(report.failures.filter((result) => result.rule === 'C6').length, 2);
});

test('C1 dated but placeholder Results fail', () => {
  const dashed = suiteFiles({ results: '| 2026-12-07 | — | — | — |' });
  const pending = suiteFiles({
    id: 'fg-902',
    results: '| 2026-12-07 | pending | — | pending |',
  });
  const { repo, root } = makeTree({
    suites: [
      { name: 'fg-901-a', files: dashed },
      { name: 'fg-902-b', files: pending },
    ],
  });
  const report = run({ root, repo });
  assert.equal(report.failures.filter((result) => result.rule === 'C1').length, 2);
});

test('C7 an ID-only or dash matrix row fails a done suite', () => {
  const files = suiteFiles({ matrix: '| FR1 | — | — | — | — |' });
  const { repo, root } = makeTree({ suites: [{ name: 'fg-901-a', files }] });
  const report = run({ root, repo });
  assert.equal(report.ok, false);
  assert.ok(report.failures.some((result) => result.rule === 'C7'));
});

test('C13 ignores escaped pipes and pipes inside code spans', () => {
  const files = suiteFiles({
    deferred: [
      '| ID | Item | Source | Category | Follow-up | State |',
      '|---|---|---|---|---|---|',
      '| D1 | A \\| B | self | Tooling | `a|b` | open |',
    ].join('\n'),
  });
  const { repo, root } = makeTree({ suites: [{ name: 'fg-901-a', files }] });
  const report = run({ root, repo });
  assert.ok(!report.warnings.some((result) => result.rule === 'C13'));
});

test('FR10 CI wiring runs the checker and its tests', () => {
  const repo = path.dirname(__dirname);
  const jenkins = fs.readFileSync(path.join(repo, 'Jenkinsfile'), 'utf8');
  const verify = fs.readFileSync(path.join(repo, 'scripts/verify-local.sh'), 'utf8');
  for (const text of [jenkins, verify]) {
    assert.match(text, /planning\/check-claims\.js/);
    assert.match(text, /planning\/check-claims\.test\.js/);
  }
});

test('FR6 deferred-register counts contradicting prose warn', () => {
  const files = suiteFiles({
    deferred: [
      '| ID | Item | Source | Category | Follow-up | State |',
      '|---|---|---|---|---|---|',
      '| D1 | One | self | Tooling | follow-up | open |',
      '| D2 | Two | self | Tooling | follow-up | open |',
    ].join('\n'),
    extraZero: '\nThe one open follow-up is D1.\n',
  });
  const { repo, root } = makeTree({ suites: [{ name: 'fg-901-a', files }] });
  const report = run({ root, repo });
  assert.ok(report.warnings.some((result) => result.rule === 'C10'));
});

test('FR7 done suites may not keep placeholders', () => {
  const files = suiteFiles({ results: '| — | — | — | Not run |' });
  const { repo, root } = makeTree({ suites: [{ name: 'fg-901-a', files }] });
  const report = run({ root, repo });
  assert.ok(report.failures.some((result) => result.rule === 'C1' || result.rule === 'C7'));
});

test('FR8 an existing evidence path must resolve; pending is allowed', () => {
  const missing = suiteFiles({
    evidence: [
      '| Claim | Evidence | Checked |',
      '|---|---|---|',
      '| Implementation merged | backend/src/missing.js | ☑ |',
    ].join('\n'),
  });
  const pending = suiteFiles({
    id: 'fg-902',
    evidence: [
      '| Claim | Evidence | Checked |',
      '|---|---|---|',
      '| Implementation merged | pending:backend/src/future.js | ☐ |',
    ].join('\n'),
  });
  const { repo, root } = makeTree({
    suites: [
      { name: 'fg-901-a', files: missing },
      { name: 'fg-902-b', files: pending },
    ],
  });
  const report = run({ root, repo });
  assert.ok(report.failures.some((result) => result.rule === 'C8'));
  assert.ok(!report.failures.some((result) => result.file.includes('fg-902-b')));
});

test('FR6 a referenced follow-up that is not a known suite warns', () => {
  const files = suiteFiles({
    deferred: [
      '| ID | Item | Source | Category | Follow-up | State |',
      '|---|---|---|---|---|---|',
      '| D1 | One | self | Tooling | fg-999 | open |',
    ].join('\n'),
  });
  const { repo, root } = makeTree({ suites: [{ name: 'fg-901-a', files }] });
  const report = run({ root, repo });
  assert.ok(report.warnings.some((result) => result.rule === 'C9' && /fg-999/.test(result.message)));
});

test('FR7 an unresolved "to be filled in" placeholder fails a done suite', () => {
  const files = suiteFiles({ extraImplementation: '\nTo be filled in when implementation starts.\n' });
  const { repo, root } = makeTree({ suites: [{ name: 'fg-901-a', files }] });
  const report = run({ root, repo });
  assert.ok(report.failures.some((result) => result.rule === 'C7'));
});

test('C11 remote evidence warns only when resolution is requested and fails', () => {
  const files = suiteFiles({
    evidence: [
      '| Claim | Evidence | Checked |',
      '|---|---|---|',
      '| Implementation merged | PR #123 | ☑ |',
    ].join('\n'),
  });
  const { repo, root } = makeTree({ suites: [{ name: 'fg-901-a', files }] });
  const report = run({ root, repo, resolveRemote: true, resolver: () => null });
  assert.ok(report.warnings.some((result) => result.rule === 'C11'));
});

test('C13 a table row with the wrong column count warns', () => {
  const files = suiteFiles({
    deferred: [
      '| ID | Item | Source | Category | Follow-up | State |',
      '|---|---|---|---|---|---|',
      '| D1 | Two columns |',
    ].join('\n'),
  });
  const { repo, root } = makeTree({ suites: [{ name: 'fg-901-a', files }] });
  const report = run({ root, repo });
  assert.ok(report.warnings.some((result) => result.rule === 'C13'));
});

test('FR9 emits stable rule IDs and a non-zero CLI exit on failure', () => {
  const files = suiteFiles({ pr: 'null' });
  const { repo, root } = makeTree({ suites: [{ name: 'fg-901-a', files }] });
  const report = run({ root, repo });
  assert.ok(report.results.every((result) => /^C\d+$/.test(result.rule)));
  assert.equal(report.ok, false);

  const cli = spawnSync(process.execPath, [path.join(__dirname, 'check-claims.js'), '--json'], {
    cwd: path.dirname(__dirname),
    encoding: 'utf8',
  });
  assert.equal(cli.status, 0, cli.stderr);
  const parsed = JSON.parse(cli.stdout);
  assert.equal(typeof parsed.ok, 'boolean');
});

test('FR10 default mode makes no resolver/network call', () => {
  let called = false;
  const files = suiteFiles();
  const { repo, root } = makeTree({ suites: [{ name: 'fg-901-a', files }] });
  const report = checkClaims({
    root,
    repoRoot: repo,
    resolver: () => { called = true; return true; },
  });
  assert.equal(called, false);
  assert.equal(report.ok, true);
});

test('NFR1 output is deterministic', () => {
  const files = suiteFiles();
  const { repo, root } = makeTree({ suites: [{ name: 'fg-901-a', files }] });
  assert.deepEqual(run({ root, repo }), run({ root, repo }));
});

test('NFR2 the checker never writes', () => {
  const files = suiteFiles();
  const { repo, root } = makeTree({ suites: [{ name: 'fg-901-a', files }] });
  const before = fs.readFileSync(path.join(root, 'fg-901-a', '00_ARCHITECT_CHECKLIST.md'), 'utf8');
  run({ root, repo });
  const after = fs.readFileSync(path.join(root, 'fg-901-a', '00_ARCHITECT_CHECKLIST.md'), 'utf8');
  assert.equal(after, before);
});

test('NFR3 suite without frontmatter is skipped', () => {
  const { repo, root } = makeTree({
    suites: [{
      name: 'fg-901-legacy',
      files: { zero: '# Legacy\n\nNo frontmatter.\n', implementation: '# 03\n' },
    }],
  });
  const report = run({ root, repo });
  assert.deepEqual(report.results, []);
});

test('NFR4 warnings stay warnings by default and fail under --strict', () => {
  const files = suiteFiles({ pr: 'null' });
  const { repo, root } = makeTree({ suites: [{ name: 'fg-901-a', files }] });
  const relaxed = run({ root, repo });
  assert.equal(relaxed.ok, false); // C1 is a hard failure
  const duplicate = suiteFiles({ matrix: '| FR1 | a | b | c | d |\n| FR1 | e | f | g | h |' });
  const warningOnly = makeTree({ suites: [{ name: 'fg-910-a', files: duplicate }] });
  const warnReport = run({ root: warningOnly.root, repo: warningOnly.repo });
  assert.equal(warnReport.ok, true);
  const strictReport = run({ root: warningOnly.root, repo: warningOnly.repo, strict: true });
  assert.equal(strictReport.ok, false);
});
