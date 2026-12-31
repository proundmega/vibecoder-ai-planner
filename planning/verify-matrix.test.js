'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const {
  MatrixError,
  parseArgs,
  buildCommand,
  parseTestFiles,
  parseMatrix,
  runCommand,
} = require('./verify-matrix');

const SCRIPT = path.join(__dirname, 'verify-matrix.js');
const REPO_ROOT = path.resolve(__dirname, '..');
const tempDirs = [];

function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-matrix-'));
  tempDirs.push(root);
  return root;
}

after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function row({ req = 'FR1', layer = 'unit', testFile = '', testCase = 'passes', command }) {
  return `| ${req} | ${layer} | ${testFile} | ${testCase} | ${command} |`;
}

function writeSuite(root, rows, { id = 'fg-999' } = {}) {
  const dir = path.join(root, 'planning', `${id}-fixture`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '03_ARCHITECT_IMPLEMENTATION.md'), [
    '# 03 — Fixture',
    '',
    '## Verification matrix (canonical)',
    '',
    '| Req | Layer | Test file | Test case | Command |',
    '|---|---|---|---|---|',
    ...rows,
    '',
    '## Results',
    '',
  ].join('\n'));
  return dir;
}

function writeTestFile(root, rel, { id, fail = false, marker = null } = {}) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = [
    `// ${id || 'FR1'}`,
    "const test = require('node:test');",
    "const assert = require('node:assert/strict');",
    ...(marker ? [
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      `test('marker', () => { fs.writeFileSync(${JSON.stringify(path.join(root, marker))}, 'ran'); });`,
    ] : []),
    `test('${id || 'FR1'} fixture', () => { assert.equal(1, ${fail ? 2 : 1}); });`,
    '',
  ].join('\n');
  fs.writeFileSync(file, body);
  return file;
}

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 15000,
    ...options,
  });
}

function runJson(root, extra = []) {
  const result = runCli(['--suite', 'fg-999', '--root', root, '--json', ...extra]);
  let report = null;
  try { report = JSON.parse(result.stdout); } catch { /* assertion reports output */ }
  return { result, report };
}

test('FR1 parses a fixture matrix and runs an allowlisted command with shell:false metadata', () => {
  const root = makeRoot();
  writeTestFile(root, 'backend/pass.test.js', { id: 'FR1' });
  writeSuite(root, [row({
    testFile: '`backend/pass.test.js`',
    command: '`cd backend && node --test pass.test.js`',
  })]);

  const { result, report } = runJson(root);

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.ok(report, `expected JSON report: ${result.stdout}`);
  assert.equal(report.suite, 'fg-999');
  assert.equal(report.dryRun, false);
  assert.equal(report.requirements[0].status, 'passed');
  assert.equal(report.requirements[0].preflight.status, 'ok');
  assert.equal(report.requirements[0].commands[0].status, 'passed');
  assert.deepEqual(report.requirements[0].commands[0].argv, ['node', '--test', 'pass.test.js']);
  assert.equal(report.requirements[0].commands[0].cwd, fs.realpathSync(path.join(root, 'backend')));
  assert.equal(report.summary.passed, 1);
  assert.equal(report.summary.commandsPassed, 1);
});

test('FR1 supports multiple commands per row and reports failure exit codes', () => {
  const root = makeRoot();
  writeTestFile(root, 'backend/pass.test.js', { id: 'FR1' });
  writeTestFile(root, 'backend/fail.test.js', { id: 'FR1', fail: true });
  writeSuite(root, [row({
    testFile: '`backend/pass.test.js`, `backend/fail.test.js`',
    command: '`cd backend && node --test pass.test.js` + `cd backend && node --test fail.test.js`',
  })]);

  const { result, report } = runJson(root);

  assert.equal(result.status, 1);
  assert.equal(report.requirements[0].status, 'failed');
  assert.equal(report.requirements[0].commands[0].status, 'passed');
  assert.equal(report.requirements[0].commands[1].status, 'failed');
  assert.equal(report.requirements[0].commands[1].exitCode, 1);
  assert.equal(report.summary.commands, 2);
  assert.equal(report.summary.commandsFailed, 1);
});

test('FR1 supports dry-run without spawning commands, then runs the command normally', () => {
  const root = makeRoot();
  writeTestFile(root, 'marker.test.js', { id: 'FR1', marker: 'marker.txt' });
  writeSuite(root, [row({
    testFile: '`marker.test.js`',
    command: '`node --test marker.test.js`',
  })]);

  const dry = runJson(root, ['--dry-run']);
  assert.equal(dry.result.status, 0, dry.result.stderr || dry.result.stdout);
  assert.equal(dry.report.dryRun, true);
  assert.equal(dry.report.requirements[0].status, 'dry-run');
  assert.equal(dry.report.requirements[0].commands[0].status, 'dry-run');
  assert.equal(fs.existsSync(path.join(root, 'marker.txt')), false);

  const actual = runJson(root);
  assert.equal(actual.result.status, 0, actual.result.stderr || actual.result.stdout);
  assert.equal(fs.existsSync(path.join(root, 'marker.txt')), true);
});

test('FR1 validates CLI args and kills timed-out commands', async () => {
  assert.throws(() => parseArgs([]), MatrixError);
  assert.throws(() => parseArgs(['--suite', 'fg-152', '--suite', 'fg-151']), /requires a value|mutually|only be specified once/);
  assert.throws(() => parseArgs(['--suite', 'fg-152', '--timeout', '0']), /between 1 and 3600/);
  assert.throws(() => parseArgs(['--suite', 'fg-152', '--timeout', '9999']), /between 1 and 3600/);
  assert.equal(parseArgs(['--suite', 'fg-152', '--timeout', '5']).timeoutSeconds, 5);

  const root = makeRoot();
  fs.mkdirSync(path.join(root, 'backend'), { recursive: true });
  const command = buildCommand('cd backend && node --test pass.test.js', { root });
  const result = await runCommand({
    ...command,
    argv: [process.execPath, '-e', 'setTimeout(() => {}, 10000)'],
  }, { root, timeoutMs: 75 });
  assert.equal(result.status, 'failed');
  assert.equal(result.timedOut, true);
  assert.match(result.error, /timed out/);
});

test('FR2 preflight fails clsosed before execution for missing test files', () => {
  const root = makeRoot();
  writeTestFile(root, 'marker.test.js', { id: 'FR2', marker: 'ran.txt' });
  writeSuite(root, [row({
    req: 'FR2',
    testFile: '`missing.test.js`',
    command: '`node --test marker.test.js`',
  })]);

  const { result, report } = runJson(root);

  assert.equal(result.status, 1);
  assert.equal(fs.existsSync(path.join(root, 'ran.txt')), false);
  assert.equal(report.preflightErrors[0].type, 'preflight');
  assert.match(report.preflightErrors[0].message, /missing test file/);
  assert.equal(report.requirements[0].status, 'failed');
});

test('FR2 preflight requires the requirement ID in a referenced test file', () => {
  const root = makeRoot();
  writeTestFile(root, 'empty.test.js', { id: 'OTHER' });
  writeSuite(root, [row({
    req: 'FR2',
    testFile: '`empty.test.js`',
    command: '`node --test empty.test.js`',
  })]);

  const { result, report } = runJson(root);

  assert.equal(result.status, 1);
  assert.equal(report.requirements[0].preflight.missingRequirement, true);
  assert.match(report.preflightErrors[0].message, /FR2 is not referenced/);
});

test('FR2 preflight accepts requirement ID in any of multiple files and skips prose-only cells', () => {
  const root = makeRoot();
  writeTestFile(root, 'empty.test.js', { id: 'OTHER' });
  writeTestFile(root, 'pass.test.js', { id: 'FR2' });
  writeSuite(root, [
    row({
      req: 'FR2',
      testFile: '`empty.test.js`, `pass.test.js`',
      command: '`node --test pass.test.js`',
    }),
    row({
      req: 'NFR1',
      testFile: 'n/a — manual verification',
      command: '`node --test pass.test.js`',
    }),
  ]);

  const { result, report } = runJson(root);

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(report.requirements[0].preflight.status, 'ok');
  assert.equal(report.requirements[1].preflight.status, 'skipped');
  assert.equal(report.summary.passed, 2);
});

test('FR2 extracts referenced test files, raw paths/globs, and rejects malformed cells', () => {
  assert.deepEqual(parseTestFiles('`a.test.js`, `b.test.js`; see notes'), ['a.test.js', 'b.test.js']);
  assert.deepEqual(parseTestFiles('missing.test.js'), ['missing.test.js']);
  assert.deepEqual(parseTestFiles('planning/missing.test.js'), ['planning/missing.test.js']);
  assert.deepEqual(parseTestFiles('`planning/*.test.js`'), ['planning/*.test.js']);
  assert.deepEqual(parseTestFiles('n/a — manual verification'), []);
  assert.deepEqual(parseTestFiles('existing backend/frontend suites; migration rollback'), []);
  assert.throws(() => parseTestFiles('`planning/*.test.?s`'), /unsupported glob/);
  assert.throws(() => parseMatrix('## Verification matrix\n\n| Req | Layer | Test file | Test case | Command |\n|---|---|---|---|---|\n| FR1 | unit | x | y | prose only |\n'), /no runnable command/);
  assert.throws(() => parseMatrix('## Other\n'), /missing the canonical Verification matrix/);
});

test('FR3 integrates with verify-local, docs and Jenkins planning checks', () => {
  const help = spawnSync('bash', [path.join(REPO_ROOT, 'scripts/verify-local.sh'), '--help'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--matrix <suite>/);

  const combined = spawnSync('bash', [
    path.join(REPO_ROOT, 'scripts/verify-local.sh'),
    '--matrix', 'fg-152', '--quick',
  ], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(combined.status, 2);
  assert.match(combined.stderr, /cannot be combined/);

  const verifyLocal = fs.readFileSync(path.join(REPO_ROOT, 'scripts/verify-local.sh'), 'utf8');
  assert.match(verifyLocal, /planning\/verify-matrix\.js/);
  const jenkins = fs.readFileSync(path.join(REPO_ROOT, 'Jenkinsfile'), 'utf8');
  assert.match(jenkins, /node --test planning\/verify-matrix\.test\.js/);
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'planning/README.md'), 'utf8');
  assert.match(readme, /verify-matrix\.js/);
  const agents = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');
  assert.match(agents, /verify-matrix\.js/);
});

test('FR1 rejects an unsupported inline-code command span even beside a runnable span', () => {
  const root = makeRoot();
  writeTestFile(root, 'pass.test.js', { id: 'FR1' });
  writeSuite(root, [row({
    testFile: '`pass.test.js`',
    command: '`node --test pass.test.js` + `curl http://example.com`',
  })]);

  const { result, report } = runJson(root, ['--dry-run']);

  assert.equal(result.status, 1);
  assert.ok(report.preflightErrors.some(error => /curl.*not allowlisted/.test(error.message)));
});

test('FR2 fails closed for raw missing paths and expands safe in-root globs', () => {
  const missingRoot = makeRoot();
  writeTestFile(missingRoot, 'pass.test.js', { id: 'FR2' });
  writeSuite(missingRoot, [row({
    req: 'FR2',
    testFile: 'missing.test.js',
    command: '`node --test pass.test.js`',
  })]);
  const missing = runJson(missingRoot);
  assert.equal(missing.result.status, 1);
  assert.match(missing.report.preflightErrors[0].message, /missing test file: missing[.]test[.]js/);

  const globRoot = makeRoot();
  const fixtureFile = path.join(globRoot, 'planning', 'fixture.test.js');
  fs.mkdirSync(path.dirname(fixtureFile), { recursive: true });
  fs.writeFileSync(fixtureFile, [
    '// FR2',
    "const test = require('node:test');",
    "const assert = require('node:assert/strict');",
    "test('FR2 glob fixture', () => assert.equal(1, 1));",
    '',
  ].join('\n'));
  writeSuite(globRoot, [row({
    req: 'FR2',
    testFile: '`planning/*.test.js`',
    command: '`node --test planning/fixture.test.js`',
  })]);
  const glob = runJson(globRoot);
  assert.equal(glob.result.status, 0, glob.result.stderr || glob.result.stdout);
  assert.equal(glob.report.requirements[0].preflight.status, 'ok');
});

test('NFR1 rejects symlink escapes for test files and suite directories', () => {
  const root = makeRoot();
  const outside = makeRoot();
  const outsideFile = path.join(outside, 'outside.test.js');
  fs.writeFileSync(outsideFile, '// FR1\nconst test = require(\'node:test\'); test(\'outside\', () => {});\n');
  fs.symlinkSync(outsideFile, path.join(root, 'link.test.js'));
  writeSuite(root, [row({
    testFile: '`link.test.js`',
    command: '`node --test link.test.js`',
  })]);
  const { result, report } = runJson(root);
  assert.equal(result.status, 1);
  assert.match(report.preflightErrors[0].message, /symlink escapes the repository root/);

  const suiteRoot = makeRoot();
  fs.mkdirSync(path.join(suiteRoot, 'planning'), { recursive: true });
  const outsideSuite = path.join(outside, 'escape-suite');
  fs.mkdirSync(outsideSuite, { recursive: true });
  fs.writeFileSync(path.join(outsideSuite, '03_ARCHITECT_IMPLEMENTATION.md'), '# 03\n');
  fs.symlinkSync(outsideSuite, path.join(suiteRoot, 'planning', 'fg-999-escape'));
  assert.throws(
    () => require('./verify-matrix').resolveSuiteDir({ suite: 'fg-999', root: suiteRoot }),
    /escapes the repository root/
  );
  const dirLink = path.join(suiteRoot, 'escape-dir');
  fs.symlinkSync(outsideSuite, dirLink);
  assert.throws(
    () => require('./verify-matrix').resolveSuiteDir({ dir: 'escape-dir', root: suiteRoot }),
    /escapes the repository root/
  );

  const scriptRoot = makeRoot();
  const outsideScript = path.join(outside, 'outside.js');
  fs.writeFileSync(outsideScript, 'process.stdout.write("OUTSIDE_EXECUTED");\n');
  fs.mkdirSync(path.join(scriptRoot, 'planning'), { recursive: true });
  fs.mkdirSync(path.join(scriptRoot, 'scripts'), { recursive: true });
  fs.symlinkSync(outsideScript, path.join(scriptRoot, 'planning', 'evil.js'));
  fs.symlinkSync(outsideScript, path.join(scriptRoot, 'scripts', 'evil.sh'));
  assert.throws(
    () => buildCommand('node planning/evil.js', { root: scriptRoot }),
    /symlink escapes the repository root/
  );
  assert.throws(
    () => buildCommand('bash scripts/evil.sh', { root: scriptRoot }),
    /symlink escapes the repository root/
  );
});

test('NFR1 rejects shell metacharacters, unsafe paths and unknown runners', () => {
  const root = makeRoot();
  fs.mkdirSync(path.join(root, 'backend'), { recursive: true });
  const unsafe = [
    'cd backend && npm test; touch pwned',
    'node --test x.js && touch pwned',
    'node --test $(touch pwned)',
    'node --test x.js | cat',
    'node --test x.js > out',
    'curl http://example.com',
    'node -e "process.exit(0)"',
    'bash -c "touch pwned"',
    'cd ../outside && node --test x.js',
    'cd /tmp && node --test x.js',
    'cd backend && npm run evil',
    'cd backend && npm test\nrm -rf .',
    'npx jest --config ../../x',
    'node --test --import=/tmp/evil.mjs pass.test.js',
    'node --test --test-reporter-destination=/tmp/out.txt pass.test.js',
    'npx jest --config=/tmp/evil.js',
    'npx jest --config=../evil.js',
    'npm test --prefix=..',
    'npm test --prefix=../outside',
    'mvn -f../pom.xml test',
    'mvn test deploy',
    'node --test pass.test.js --test-reporter=spec',
  ];
  for (const command of unsafe) {
    assert.throws(
      () => buildCommand(command, { root }),
      /unsupported|allowlisted|unsafe|traversal|root|escapes|absolute|safe relative|single line|shell/,
      command
    );
  }
});

test('FR1 allows npm run test:integration with safe args and rejects other npm scripts', () => {
  const root = makeRoot();
  fs.mkdirSync(path.join(root, 'backend', 'src', '__tests__', 'integration'), { recursive: true });
  const command = buildCommand(
    'cd backend && npm run test:integration -- --runInBand src/__tests__/integration/runtimeCredentials.integration.test.js',
    { root }
  );
  assert.deepEqual(command.argv, [
    'npm', 'run', 'test:integration', '--', '--runInBand',
    'src/__tests__/integration/runtimeCredentials.integration.test.js',
  ]);
  assert.equal(command.cwd, fs.realpathSync(path.join(root, 'backend')));
  assert.throws(
    () => buildCommand('cd backend && npm run build', { root }),
    /allowlisted|only "npm test/
  );
  assert.throws(
    () => buildCommand('cd backend && npm run test:integration -- --passWithNoTests', { root }),
    /not allowlisted/
  );
});

test('NFR1 CLI rejects an unsafe command before spawning and bounds captured output', async () => {
  const root = makeRoot();
  writeTestFile(root, 'pass.test.js', { id: 'FR1' });
  writeSuite(root, [row({
    testFile: '`pass.test.js`',
    command: '`node --test pass.test.js; touch pwned`',
  })]);
  const { result, report } = runJson(root);
  assert.equal(result.status, 1);
  assert.equal(fs.existsSync(path.join(root, 'pwned')), false);
  assert.match(report.preflightErrors[0].message, /unsupported|allowlisted/);

  const command = buildCommand('node --test pass.test.js', { root });
  const output = await runCommand({
    ...command,
    argv: [process.execPath, '-e', "process.stdout.write('x'.repeat(10000))"],
  }, { root, timeoutMs: 5000 });
  assert.equal(output.status, 'passed');
  assert.ok(output.stdoutTail.length <= 4000);
});

test('NFR1 timeout kills the process group and settles even with a grandchild holding stdio', async () => {
  const root = makeRoot();
  const command = buildCommand('node --test pass.test.js', { root });
  const script = [
    "const { spawn } = require('child_process');",
    "const grandchild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { stdio: 'inherit' });",
    "process.stdout.write(String(grandchild.pid));",
    "setTimeout(() => {}, 5000);",
  ].join(' ');
  let pid = null;
  try {
    const started = Date.now();
    const result = await runCommand({
      ...command,
      argv: [process.execPath, '-e', script],
    }, { root, timeoutMs: 100 });
    assert.equal(result.timedOut, true);
    assert.ok(Date.now() - started < 1500, 'timeout should settle promptly');
    const match = String(result.stdoutTail).match(/\d+/);
    assert.ok(match, `expected grandchild pid in output: ${result.stdoutTail}`);
    pid = Number(match[0]);
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.throws(() => process.kill(pid, 0));
  } finally {
    if (pid) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* already dead */ }
    }
  }
});

test('NFR2 script is dependency-free and existing planning checkers remain runnable', () => {
  const source = fs.readFileSync(SCRIPT, 'utf8');
  const requires = [...source.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map(m => m[1]);
  assert.deepEqual(requires.sort(), [
    './lib/planning',
    'child_process',
    'fs',
    'path',
  ]);
  const check = spawnSync(process.execPath, [path.join(REPO_ROOT, 'planning/check-claims.js')], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equal(check.status, 0, check.stderr || check.stdout);
});
