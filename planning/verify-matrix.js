#!/usr/bin/env node
'use strict';

/*
 * fg-152: deterministic, allowlisted verification-matrix runner.
 *
 * Parses a suite's 03 Verification matrix, preflights referenced test files and
 * requirement IDs, then runs only allowlisted local commands with shell:false.
 * Planning Markdown is treated as untrusted input: command text is never passed
 * to a shell and unknown runners/metacharacters fail closed.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { sectionTable, frontmatter } = require('./lib/planning');

const DEFAULT_TIMEOUT_SECONDS = 300;
const MAX_TIMEOUT_SECONDS = 3600;
const MAX_CAPTURE_CHARS = 65536;
const MAX_TAIL_CHARS = 4000;
const SAFE_TOKEN = /^[A-Za-z0-9_./:=@,+%-]+$/;
const RUNNERS = new Set(['npm', 'npx', 'node', 'bash', 'mvn']);
const SAFE_TEST_FLAGS = new Set([
  '--run', '--runInBand', '--silent', '--coverage', '--ci', '--no-cache',
]);
const SAFE_MVN_FLAGS = new Set(['-B', '-q', '-ntp', '-o']);

class MatrixError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MatrixError';
  }
}

function parseArgs(argv) {
  const options = {
    suite: null,
    dir: null,
    root: null,
    dryRun: false,
    json: false,
    timeoutSeconds: DEFAULT_TIMEOUT_SECONDS,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    if (arg === '--dry-run') {
      options.dryRun = true;
      continue;
    }
    if (arg === '--json') {
      options.json = true;
      continue;
    }
    if (arg === '--suite' || arg === '--dir' || arg === '--root' || arg === '--timeout') {
      const value = argv[index + 1];
      if (value == null || value.startsWith('--')) {
        throw new MatrixError(`${arg} requires a value`);
      }
      index += 1;
      if (arg === '--suite') {
        if (options.suite != null) throw new MatrixError('--suite may only be specified once');
        options.suite = value;
      }
      if (arg === '--dir') {
        if (options.dir != null) throw new MatrixError('--dir may only be specified once');
        options.dir = value;
      }
      if (arg === '--root') {
        if (options.root != null) throw new MatrixError('--root may only be specified once');
        options.root = value;
      }
      if (arg === '--timeout') {
        const parsed = Number(value);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_TIMEOUT_SECONDS) {
          throw new MatrixError(
            `--timeout must be an integer between 1 and ${MAX_TIMEOUT_SECONDS} seconds`
          );
        }
        options.timeoutSeconds = parsed;
      }
      continue;
    }
    throw new MatrixError(`Unknown option: ${arg}`);
  }
  if (!options.help) {
    if (!options.suite && !options.dir) {
      throw new MatrixError('--suite <id> or --dir <path> is required');
    }
    if (options.suite && options.dir) {
      throw new MatrixError('--suite and --dir are mutually exclusive');
    }
  }
  return options;
}

function usage() {
  return [
    'Usage: node planning/verify-matrix.js --suite <id|dir> [options]',
    '',
    'Options:',
    '  --suite <id>       Planning suite id (e.g. fg-152) or directory name',
    '  --dir <path>       Explicit suite directory (relative to --root)',
    '  --root <dir>       Repository/fixture root (default: repo root)',
    '  --dry-run          Parse and preflight only; never spawn commands',
    '  --json             Print a machine-readable report',
    '  --timeout <sec>    Per-command timeout, 1..3600 (default 300)',
    '  -h, --help         Show this help',
    '',
    'Commands are read from inline-code spans in the 03 Verification matrix Command',
    'column. Only allowlisted local runners (npm test, npm run test:integration,',
    'npx jest/vitest, node --test, node planning|scripts/*.js, bash scripts/*.sh,',
    'mvn test) with optional',
    '`cd <safe-relative-dir> &&` are accepted. Commands run with shell:false.',
  ].join('\n');
}

function safeRelativePath(value, field) {
  if (typeof value !== 'string' || !value || !SAFE_TOKEN.test(value)) {
    throw new MatrixError(`${field} contains unsupported characters: ${value}`);
  }
  if (value.startsWith('/') || value.includes('\\')) {
    throw new MatrixError(`${field} must be a safe relative path: ${value}`);
  }
  const segments = value.split('/');
  if (segments.some(segment => segment === '..' || segment === '')) {
    throw new MatrixError(`${field} must stay within the repository root: ${value}`);
  }
  return value;
}

function isWithinRoot(rootReal, candidate) {
  return candidate === rootReal || candidate.startsWith(rootReal + path.sep);
}

function assertSafeToken(token) {
  if (!SAFE_TOKEN.test(token)) {
    throw new MatrixError(`unsupported shell token "${token}" in command`);
  }
  if (token.includes('..')) {
    throw new MatrixError(`path traversal is not allowed in command: ${token}`);
  }
  const parts = token.split('=');
  for (const part of parts.slice(1)) {
    if (part.startsWith('/') || part.includes('..')) {
      throw new MatrixError(`unsafe path value in command token: ${token}`);
    }
  }
  if (token.startsWith('/') || token.includes('~') || token.includes('\\')) {
    throw new MatrixError(`absolute paths are not allowed in command: ${token}`);
  }
}

function assertArgWithinRoot(arg, cwdReal, rootReal) {
  const resolved = path.resolve(cwdReal, arg);
  if (!isWithinRoot(rootReal, resolved)) {
    throw new MatrixError(`path argument escapes the repository root: ${arg}`);
  }
  if (fs.existsSync(resolved)) {
    const real = fs.realpathSync(resolved);
    if (!isWithinRoot(rootReal, real)) {
      throw new MatrixError(`path argument symlink escapes the repository root: ${arg}`);
    }
  }
}

function buildCommand(raw, { root = path.resolve(__dirname, '..') } = {}) {
  const text = String(raw || '').trim();
  if (!text) throw new MatrixError('empty command');
  if (/[\r\n]/.test(text)) throw new MatrixError('command must be a single line');
  let dir = '.';
  let core = text;
  if (/^cd(\s|$)/.test(core)) {
    const match = core.match(/^cd\s+(\S+)\s+&&\s+(.+)$/);
    if (!match) {
      throw new MatrixError(`unsupported cd form (use exactly "cd <dir> && <command>"): ${text}`);
    }
    dir = safeRelativePath(match[1], 'working directory');
    if (dir === '.') throw new MatrixError('cd directory must name a subdirectory');
    core = match[2].trim();
  }
  if (!core) throw new MatrixError('command is empty');
  const tokens = core.split(/\s+/).filter(Boolean);
  for (const token of tokens) assertSafeToken(token);
  const [bin, sub] = tokens;
  if (!RUNNERS.has(bin)) {
    throw new MatrixError(`command runner "${bin}" is not allowlisted`);
  }
  const pathArgs = [];
  if (bin === 'npm') {
    let rest;
    let label;
    if (sub === 'test') {
      rest = tokens.slice(2);
      label = 'npm test';
    } else if (sub === 'run' && tokens[2] === 'test:integration') {
      rest = tokens.slice(3);
      label = 'npm run test:integration';
    } else {
      throw new MatrixError('only "npm test -- ..." and "npm run test:integration -- ..." are allowlisted');
    }
    if (rest.length > 0) {
      if (rest[0] !== '--') {
        throw new MatrixError(`${label} arguments must follow "--"`);
      }
      for (const arg of rest.slice(1)) {
        if (arg === '--') throw new MatrixError(`duplicate "--" in ${label} command`);
        if (arg.startsWith('--')) {
          if (!SAFE_TEST_FLAGS.has(arg)) throw new MatrixError(`${label} flag "${arg}" is not allowlisted`);
        } else if (arg.startsWith('-')) {
          throw new MatrixError(`${label} flag "${arg}" is not allowlisted`);
        } else {
          pathArgs.push(arg);
        }
      }
    }
  } else if (bin === 'npx') {
    if (!['jest', 'vitest'].includes(sub)) {
      throw new MatrixError('only "npx jest" and "npx vitest" are allowlisted');
    }
    let rest = tokens.slice(2);
    if (sub === 'vitest' && rest[0] === 'run') rest = rest.slice(1);
    for (const arg of rest) {
      if (arg.startsWith('--')) {
        if (!SAFE_TEST_FLAGS.has(arg)) throw new MatrixError(`test runner flag "${arg}" is not allowlisted`);
      } else if (arg.startsWith('-')) {
        throw new MatrixError(`test runner flag "${arg}" is not allowlisted`);
      } else {
        pathArgs.push(arg);
      }
    }
  } else if (bin === 'node') {
    const isTest = sub === '--test';
    const isScript = sub != null
      && /^(?:planning|scripts)\/[A-Za-z0-9._/-]+\.(?:js|mjs|cjs)$/.test(sub);
    if (!isTest && !isScript) {
      throw new MatrixError('only "node --test ..." or a planning/scripts JS file is allowlisted');
    }
    if (isScript) pathArgs.push(sub);
    for (const arg of tokens.slice(2)) {
      if (arg.startsWith('-')) throw new MatrixError(`node flag "${arg}" is not allowlisted`);
      pathArgs.push(arg);
    }
  } else if (bin === 'bash') {
    if (!sub || !/^scripts\/[A-Za-z0-9._/-]+\.sh$/.test(sub)) {
      throw new MatrixError('only "bash scripts/<file>.sh" is allowlisted');
    }
    if (tokens.length !== 2) throw new MatrixError('arguments to bash scripts are not allowlisted');
    pathArgs.push(sub);
  } else if (bin === 'mvn') {
    const rest = tokens.slice(1);
    const goals = rest.filter(token => !token.startsWith('-'));
    if (goals.length !== 1 || goals[0] !== 'test') {
      throw new MatrixError('only the single Maven "test" goal is allowlisted');
    }
    for (const flag of rest.filter(token => token.startsWith('-'))) {
      if (!SAFE_MVN_FLAGS.has(flag)) throw new MatrixError(`Maven flag "${flag}" is not allowlisted`);
    }
  }
  const rootReal = fs.existsSync(root) ? fs.realpathSync(root) : path.resolve(root);
  const cwd = path.resolve(rootReal, dir);
  if (!isWithinRoot(rootReal, cwd)) {
    throw new MatrixError(`working directory escapes the repository root: ${dir}`);
  }
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
    throw new MatrixError(`working directory does not exist: ${dir}`);
  }
  const cwdReal = fs.realpathSync(cwd);
  if (!isWithinRoot(rootReal, cwdReal)) {
    throw new MatrixError(`working directory symlink escapes the repository root: ${dir}`);
  }
  for (const arg of pathArgs) assertArgWithinRoot(arg, cwdReal, rootReal);
  return {
    raw: text,
    cwd: cwdReal,
    argv: tokens,
  };
}

function extractCodeSpans(cell) {
  const spans = [];
  const text = String(cell || '');
  const re = /`([^`\n]+)`/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    const value = match[1].trim();
    if (value) spans.push(value);
  }
  return spans;
}

function looksLikePathCandidate(candidate) {
  if (!candidate || candidate.length > 512) return false;
  if (/[?\[\]{}]/.test(candidate)) return false;
  const allowed = /^[A-Za-z0-9._/*-]+$/.test(candidate);
  if (!allowed) return false;
  if (candidate.includes('\\')) return false;
  if (/[*?\[\]{}]/.test(candidate)) {
    return /\.(?:[A-Za-z0-9]{1,8})$/.test(candidate) || candidate.includes('/');
  }
  if (!/\.(?:js|mjs|cjs|ts|tsx|jsx|vue|java|sh|sql|json|md|txt|yml|yaml)$/i.test(candidate)) {
    return false;
  }
  return candidate.includes('/') || /^[A-Za-z0-9._-]+$/.test(candidate);
}

function tidyCandidate(value) {
  return String(value || '')
    .trim()
    .replace(/^[("'\[]+/, '')
    .replace(/[)"'\],;:]+$/, '')
    .trim();
}

function parseTestFiles(cell) {
  const text = String(cell || '');
  const files = [];
  const add = (value) => {
    const candidate = tidyCandidate(value);
    if (/[*?\[\]{}]/.test(candidate) && candidate.includes('.')) {
      if (!/^[A-Za-z0-9._/*-]+$/.test(candidate)) {
        throw new MatrixError(`unsupported glob in test file path: ${candidate}`);
      }
    }
    if (looksLikePathCandidate(candidate)) files.push(candidate);
  };
  for (const span of extractCodeSpans(text)) {
    for (const part of span.split(/[\s,]+/)) add(part);
  }
  const withoutSpans = text.replace(/`[^`\n]*`/g, ' ');
  for (const part of withoutSpans.split(/[\s,;]+/)) add(part);
  return [...new Set(files)];
}

function globToRegExp(segment) {
  const escaped = segment.split('*').map(part =>
    part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${escaped.join('.*')}$`);
}

function expandTestGlob(rootReal, pattern) {
  if (!/^[A-Za-z0-9._/*-]+$/.test(pattern)
      || pattern.startsWith('/')
      || pattern.includes('\\')
      || pattern.includes('..')
      || /[?\[\]{}]/.test(pattern)) {
    throw new MatrixError(`unsupported glob in test file path: ${pattern}`);
  }
  const segments = pattern.split('/');
  if (segments.some(segment => segment === '')) {
    throw new MatrixError(`invalid test file glob: ${pattern}`);
  }
  let current = [rootReal];
  for (const segment of segments) {
    const next = [];
    for (const base of current) {
      if (!segment.includes('*')) {
        const candidate = path.join(base, segment);
        if (!fs.existsSync(candidate)) continue;
        const real = fs.realpathSync(candidate);
        if (!isWithinRoot(rootReal, real)) {
          throw new MatrixError(`test file glob escapes the repository root: ${pattern}`);
        }
        next.push(real);
        continue;
      }
      const matcher = globToRegExp(segment);
      for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
        if (!matcher.test(entry.name)) continue;
        const candidate = path.join(base, entry.name);
        const real = fs.realpathSync(candidate);
        if (!isWithinRoot(rootReal, real)) {
          throw new MatrixError(`test file glob escapes the repository root: ${pattern}`);
        }
        next.push(real);
      }
    }
    current = next;
    if (current.length === 0) break;
  }
  const files = current.filter(candidate => fs.statSync(candidate).isFile());
  return [...new Set(files)].sort();
}

function parseMatrix(text) {
  const table = sectionTable(text, /^#{2,3} Verification matrix[^\n]*\n/m);
  if (!table) throw new MatrixError('03 is missing the canonical Verification matrix');
  const rows = [];
  for (const row of table.rows) {
    const cells = row.cells;
    if (!cells.length) continue;
    const first = String(cells[0] || '').trim();
    if (/^req(?:uirement)?$/i.test(first)) continue;
    if (!/^(?:FR|NFR)\d+$/.test(first)) {
      throw new MatrixError(`invalid verification-matrix row at line ${row.line}`);
    }
    if (cells.length !== 5) {
      throw new MatrixError(`verification-matrix row ${first} at line ${row.line} must have 5 columns`);
    }
    const commandSpans = extractCodeSpans(cells[4]);
    if (!commandSpans.length) {
      throw new MatrixError(`verification-matrix row ${first} has no runnable command span`);
    }
    rows.push({
      req: first,
      line: row.line,
      layer: cells[1].trim(),
      testFiles: parseTestFiles(cells[2]),
      testCase: cells[3].trim(),
      commandSpans,
    });
  }
  if (!rows.length) throw new MatrixError('03 verification matrix has no requirement rows');
  return rows;
}

function suiteIdFor(suiteDir) {
  const checklist = path.join(suiteDir, '00_ARCHITECT_CHECKLIST.md');
  if (fs.existsSync(checklist)) {
    const fm = frontmatter(fs.readFileSync(checklist, 'utf8'));
    if (fm && fm.id) return fm.id;
  }
  const base = path.basename(suiteDir);
  return base.match(/^((?:fg|bp|bt)-\d+)/)?.[1] || base;
}

function resolveSuiteDir({ suite, dir, root }) {
  const rootReal = fs.realpathSync(root);
  if (dir) {
    const candidate = path.resolve(rootReal, dir);
    if (!isWithinRoot(rootReal, candidate)) {
      throw new MatrixError('--dir must stay within --root');
    }
    if (!fs.existsSync(candidate) || !fs.statSync(candidate).isDirectory()) {
      throw new MatrixError(`suite directory not found: ${dir}`);
    }
    const real = fs.realpathSync(candidate);
    if (!isWithinRoot(rootReal, real)) {
      throw new MatrixError('suite directory escapes the repository root');
    }
    return real;
  }
  const bases = [path.join(rootReal, 'planning'), path.join(rootReal, 'planning', 'DONE')];
  const matches = [];
  for (const base of bases) {
    if (!fs.existsSync(base)) continue;
    for (const name of fs.readdirSync(base)) {
      const candidate = path.join(base, name);
      let real;
      try { real = fs.realpathSync(candidate); } catch { continue; }
      if (!isWithinRoot(rootReal, real)) {
        if (name === suite || name.startsWith(`${suite}-`)) {
          throw new MatrixError('suite directory escapes the repository root');
        }
        continue;
      }
      if (!fs.statSync(real).isDirectory()) continue;
      if (!fs.existsSync(path.join(real, '03_ARCHITECT_IMPLEMENTATION.md'))) continue;
      if (name === suite || name.startsWith(`${suite}-`)) matches.push(real);
    }
  }
  if (matches.length === 0) throw new MatrixError(`planning suite not found: ${suite}`);
  if (matches.length > 1) throw new MatrixError(`multiple planning suites match: ${suite}`);
  return matches[0];
}

function safeEnv(root) {
  const env = {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: process.env.HOME || root,
    TMPDIR: process.env.TMPDIR || process.env.TMP || process.env.TEMP || '/tmp',
  };
  for (const key of ['NODE_ENV', 'CI', 'JAVA_HOME']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

function appendCapped(current, chunk) {
  const next = current + chunk.toString('utf8');
  return next.length > MAX_CAPTURE_CHARS ? next.slice(-MAX_CAPTURE_CHARS) : next;
}

function runCommand(command, {
  timeoutMs = DEFAULT_TIMEOUT_SECONDS * 1000,
  root = path.resolve(__dirname, '..'),
} = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let child;
    let timer = null;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({
        command: command.raw,
        cwd: command.cwd,
        argv: command.argv,
        durationMs: Date.now() - started,
        stdoutTail: stdout.slice(-MAX_TAIL_CHARS),
        stderrTail: stderr.slice(-MAX_TAIL_CHARS),
        timedOut: outcome.timedOut === true,
        ...outcome,
      });
    };
    try {
      child = spawn(command.argv[0], command.argv.slice(1), {
        cwd: command.cwd,
        shell: false,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: safeEnv(root),
      });
    } catch (error) {
      finish({
        status: 'failed',
        exitCode: null,
        signal: null,
        error: error.message,
        timedOut: false,
      });
      return;
    }
    const killGroup = () => {
      if (process.platform !== 'win32' && child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
          return;
        } catch { /* fall back to child.kill */ }
      }
      try { child.kill('SIGKILL'); } catch { /* best effort */ }
    };
    timer = setTimeout(() => {
      timedOut = true;
      killGroup();
      try { child.stdout.destroy(); } catch { /* ignore */ }
      try { child.stderr.destroy(); } catch { /* ignore */ }
      finish({
        status: 'failed',
        exitCode: null,
        signal: 'SIGKILL',
        timedOut: true,
        error: `timed out after ${timeoutMs}ms`,
      });
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    child.stdout.on('data', (chunk) => { stdout = appendCapped(stdout, chunk); });
    child.stderr.on('data', (chunk) => { stderr = appendCapped(stderr, chunk); });
    child.on('error', (error) => {
      clearTimeout(timer);
      finish({
        status: 'failed',
        exitCode: null,
        signal: null,
        error: error.code === 'ENOENT'
          ? `command not found: ${command.argv[0]}`
          : error.message,
        timedOut,
      });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const failed = timedOut || code !== 0;
      finish({
        status: failed ? 'failed' : 'passed',
        exitCode: code == null ? null : code,
        signal: signal || null,
        timedOut,
        error: timedOut
          ? `timed out after ${timeoutMs}ms`
          : (code !== 0
            ? (signal ? `terminated by ${signal}` : `exit code ${code}`)
            : null),
      });
    });
  });
}

function preflightRows(rows, { root, suiteDir }) {
  const errors = [];
  const prepared = [];
  const rootReal = fs.realpathSync(root);
  for (const row of rows) {
    const parsedCommands = [];
    row.commandSpans.forEach((raw, index) => {
      try {
        parsedCommands.push(buildCommand(raw, { root: rootReal }));
      } catch (error) {
        errors.push({
          type: 'command',
          req: row.req,
          line: row.line,
          command: raw,
          message: error.message,
        });
        parsedCommands.push({ raw, error: error.message, index });
      }
    });

    const preflight = {
      status: 'skipped',
      testFiles: row.testFiles,
      missingFiles: [],
      missingRequirement: false,
    };
    if (row.testFiles.length > 0) {
      preflight.status = 'ok';
      const existing = [];
      for (const file of row.testFiles) {
        let resolved = null;
        if (file.includes('*')) {
          try {
            const expanded = expandTestGlob(rootReal, file);
            if (expanded.length === 0) {
              preflight.status = 'failed';
              preflight.missingFiles.push(file);
              errors.push({
                type: 'preflight',
                req: row.req,
                line: row.line,
                file,
                message: `missing test file: ${file}`,
              });
              continue;
            }
            for (const real of expanded) {
              existing.push({ file: path.relative(rootReal, real), resolved: real });
            }
            continue;
          } catch (error) {
            preflight.status = 'failed';
            errors.push({
              type: 'preflight',
              req: row.req,
              line: row.line,
              file,
              message: error.message,
            });
            continue;
          }
        }
        try {
          safeRelativePath(file, `test file path for ${row.req}`);
        } catch (error) {
          preflight.status = 'failed';
          errors.push({
            type: 'preflight',
            req: row.req,
            line: row.line,
            file,
            message: error.message,
          });
          continue;
        }
        resolved = path.resolve(rootReal, file);
        if (!isWithinRoot(rootReal, resolved)) {
          preflight.status = 'failed';
          errors.push({
            type: 'preflight',
            req: row.req,
            line: row.line,
            file,
            message: `test file escapes repository root: ${file}`,
          });
          continue;
        }
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
          preflight.status = 'failed';
          preflight.missingFiles.push(file);
          errors.push({
            type: 'preflight',
            req: row.req,
            line: row.line,
            file,
            message: `missing test file: ${file}`,
          });
          continue;
        }
        const real = fs.realpathSync(resolved);
        if (!isWithinRoot(rootReal, real)) {
          preflight.status = 'failed';
          errors.push({
            type: 'preflight',
            req: row.req,
            line: row.line,
            file,
            message: `test file symlink escapes repository root: ${file}`,
          });
          continue;
        }
        existing.push({ file, resolved: real });
      }
      if (preflight.missingFiles.length > 0) {
        // Already recorded.
      } else if (existing.length > 0) {
        const idPattern = new RegExp(`\\b${row.req}\\b`);
        const found = existing.some(({ resolved }) => {
          try {
            return idPattern.test(fs.readFileSync(resolved, 'utf8'));
          } catch {
            return false;
          }
        });
        if (!found) {
          preflight.status = 'failed';
          preflight.missingRequirement = true;
          errors.push({
            type: 'preflight',
            req: row.req,
            line: row.line,
            files: existing.map(item => item.file),
            message: `requirement ${row.req} is not referenced by its test file(s)`,
          });
        }
      }
    }
    prepared.push({
      ...row,
      commands: parsedCommands,
      preflight,
    });
  }
  return { prepared, errors };
}

async function runMatrix({
  suiteDir,
  root = path.resolve(__dirname, '..'),
  timeoutSeconds = DEFAULT_TIMEOUT_SECONDS,
  dryRun = false,
} = {}) {
  const rootReal = fs.realpathSync(root);
  const suiteReal = fs.realpathSync(suiteDir);
  if (!isWithinRoot(rootReal, suiteReal)) {
    throw new MatrixError('suite directory escapes the repository root');
  }
  const implementationPath = path.join(suiteReal, '03_ARCHITECT_IMPLEMENTATION.md');
  if (!fs.existsSync(implementationPath)) {
    throw new MatrixError('03_ARCHITECT_IMPLEMENTATION.md is missing from the suite');
  }
  const text = fs.readFileSync(implementationPath, 'utf8');
  const rows = parseMatrix(text);
  const { prepared, errors } = preflightRows(rows, {
    root: rootReal,
    suiteDir: suiteReal,
  });
  const report = {
    suite: suiteIdFor(suiteReal),
    suiteDir: suiteReal,
    root: rootReal,
    dryRun,
    timeoutSeconds,
    preflightErrors: errors,
    requirements: [],
    summary: {
      requirements: prepared.length,
      passed: 0,
      failed: 0,
      commands: 0,
      commandsPassed: 0,
      commandsFailed: 0,
      dryRun,
    },
  };
  if (errors.length > 0) {
    report.requirements = prepared.map((row) => ({
      req: row.req,
      line: row.line,
      layer: row.layer,
      testCase: row.testCase,
      testFiles: row.testFiles,
      preflight: row.preflight,
      commands: row.commands.map((command) => ({
        command: command.raw || command.command || null,
        cwd: command.cwd || null,
        argv: command.argv || null,
        status: 'not-run',
        exitCode: null,
        durationMs: 0,
        stdoutTail: '',
        stderrTail: '',
        timedOut: false,
        error: command.error || null,
      })),
      status: 'failed',
    }));
    report.summary.failed = prepared.length;
    report.summary.exitCode = 1;
    return report;
  }

  for (const row of prepared) {
    const commands = [];
    for (const command of row.commands) {
      if (dryRun) {
        commands.push({
          command: command.raw,
          cwd: command.cwd,
          argv: command.argv,
          status: 'dry-run',
          exitCode: null,
          durationMs: 0,
          error: null,
        });
        continue;
      }
      const result = await runCommand(command, {
        timeoutMs: timeoutSeconds * 1000,
        root: rootReal,
      });
      commands.push(result);
    }
    const failed = commands.some(command => command.status === 'failed');
    if (failed) report.summary.failed += 1;
    else report.summary.passed += 1;
    for (const command of commands) {
      if (command.status === 'dry-run') continue;
      report.summary.commands += 1;
      if (command.status === 'passed') report.summary.commandsPassed += 1;
      if (command.status === 'failed') report.summary.commandsFailed += 1;
    }
    report.requirements.push({
      req: row.req,
      line: row.line,
      layer: row.layer,
      testCase: row.testCase,
      testFiles: row.testFiles,
      preflight: row.preflight,
      commands,
      status: failed ? 'failed' : (dryRun ? 'dry-run' : 'passed'),
    });
  }
  report.summary.exitCode = report.summary.failed === 0 ? 0 : 1;
  return report;
}

function formatHuman(report) {
  const lines = [];
  lines.push(`Suite matrix: ${report.suite}${report.dryRun ? ' (dry-run)' : ''}`);
  for (const error of report.preflightErrors) {
    const where = error.file || error.command || '';
    lines.push(`  ERROR ${error.req} line ${error.line}: ${error.message}${where ? ` [${where}]` : ''}`);
  }
  for (const row of report.requirements) {
    const label = row.status.toUpperCase();
    const count = row.commands.length;
    lines.push(`  ${label} ${row.req} (${count} command${count === 1 ? '' : 's'})`);
    for (const command of row.commands) {
      if (command.status === 'failed') {
        lines.push(`    FAIL ${command.command}: ${command.error || 'failed'}`);
      } else if (command.status === 'dry-run') {
        lines.push(`    PLAN ${command.command}`);
      }
    }
  }
  const summary = report.summary;
  lines.push(
    `verify-matrix: ${summary.passed} passed, ${summary.failed} failed`
    + `${report.dryRun ? ' (dry-run)' : ''}`
  );
  return lines.join('\n');
}

async function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(`verify-matrix: ${error.message}`);
    console.error(usage());
    return 2;
  }
  if (options.help) {
    console.log(usage());
    return 0;
  }
  try {
    const root = path.resolve(options.root || path.resolve(__dirname, '..'));
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      throw new MatrixError(`root directory not found: ${root}`);
    }
    const suiteDir = resolveSuiteDir({
      suite: options.suite,
      dir: options.dir,
      root,
    });
    const report = await runMatrix({
      suiteDir,
      root,
      timeoutSeconds: options.timeoutSeconds,
      dryRun: options.dryRun,
    });
    if (options.json) console.log(JSON.stringify(report, null, 2));
    else console.log(formatHuman(report));
    return report.summary.exitCode;
  } catch (error) {
    if (options.json) {
      console.log(JSON.stringify({
        error: error.message,
        preflightErrors: [],
        requirements: [],
        summary: { exitCode: 1 },
      }));
    } else {
      console.error(`verify-matrix: ${error.message}`);
    }
    return 1;
  }
}

module.exports = {
  MatrixError,
  parseArgs,
  buildCommand,
  parseTestFiles,
  parseMatrix,
  resolveSuiteDir,
  runCommand,
  runMatrix,
  formatHuman,
};

if (require.main === module) {
  main().then((code) => {
    process.exitCode = code;
  });
}
