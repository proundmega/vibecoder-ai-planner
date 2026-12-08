#!/usr/bin/env node
/*
 * fg-48: deterministic planning claim checker.
 *
 * Verifies the structured evidence that planning suites already publish. It
 * never interprets design prose, never writes and makes no network call unless
 * `--resolve-remote` is passed explicitly.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const {
  read,
  frontmatter,
  collectRequirements,
  section,
  sectionTable,
  lineAt,
  splitRow,
  indexRow,
  suiteDirs,
  suiteIds,
} = require('./lib/planning');

const RULES = Object.freeze({
  C1: 'done suite evidence',
  C2: 'planned/deferred evidence',
  C3: 'in_review evidence',
  C4: 'matrix coverage',
  C5: 'index label',
  C6: 'status evidence',
  C7: 'done placeholders',
  C8: 'evidence path',
  C9: 'heuristic evidence',
  C10: 'deferred count',
  C11: 'remote evidence',
  C12: 'duplicate IDs',
  C13: 'table shape',
});

const WORD_NUMBERS = Object.freeze({
  one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
});

function lineOf(text, needle) {
  const index = String(text).indexOf(needle);
  return index === -1 ? 1 : lineAt(text, index);
}

function frontmatterLine(text, key) {
  const match = String(text).match(new RegExp(`^${key}:`, 'm'));
  return match ? lineAt(text, match.index) : 1;
}

function requirementOccurrences(text) {
  const clean = String(text || '').replace(/```[\s\S]*?```/g, '');
  const found = [];
  for (const m of clean.matchAll(/^\|\s*((?:FR|NFR)\d+)\s*\|/gm)) {
    found.push({ id: m[1], line: lineAt(clean, m.index) });
  }
  for (const m of clean.matchAll(/^\s*-\s*\*\*((?:FR|NFR)\d+)\b/gm)) {
    found.push({ id: m[1], line: lineAt(clean, m.index) });
  }
  for (const m of clean.matchAll(/^#{2,4}\s*((?:FR|NFR)\d+)\b/gm)) {
    found.push({ id: m[1], line: lineAt(clean, m.index) });
  }
  for (const m of clean.matchAll(/^\s*\*\*((?:FR|NFR)\d+)\b/gm)) {
    found.push({ id: m[1], line: lineAt(clean, m.index) });
  }
  return found;
}

function duplicateRequirements(text) {
  const seen = new Map();
  const duplicates = [];
  for (const { id, line } of requirementOccurrences(text)) {
    if (seen.has(id)) duplicates.push({ id, line });
    else seen.set(id, line);
  }
  return duplicates;
}

function isChecked(cell) {
  return /^(?:☑|\[x\]|yes|checked|true)$/i.test(String(cell || '').trim());
}

function isPlaceholderCell(cell) {
  return /^(?:—|-|pending|n\/a|not run|todo|tbd|\.\.\.|)$/i.test(String(cell || '').trim());
}

function evidencePath(cell) {
  let value = String(cell || '').replace(/`/g, '').trim();
  if (!value) return null;
  if (/^n\/a\b/i.test(value)) return null;
  if (/^pending\b/i.test(value)) return { kind: 'pending', value };
  if (/^(?:pending|create):/i.test(value)) {
    return { kind: 'pending', value: value.replace(/^(?:pending|create):/i, '').trim() };
  }
  if (/^0[0-5]\b/.test(value)) return { kind: 'doc', value: value.slice(0, 2) };
  if (/\bPR\s*#\d+/i.test(value) || /^#\d+/.test(value) || /[0-9a-f]{7,40}/i.test(value)) {
    return { kind: 'remote', value };
  }
  if (/\s/.test(value)) {
    // A short unrecognised token is likely a claim we cannot parse; a long
    // sentence is treated as prose evidence so we do not warn on every line.
    return value.length <= 40 ? { kind: 'unknown', value } : null;
  }
  if (/^(?:0[0-5]|\d\d_[\w.-]+\.md)$/.test(value)) return { kind: 'doc', value };
  if (/[\/]/.test(value) || /\.(?:md|js|ts|vue|java|sql|json|sh)$/i.test(value)) {
    return { kind: 'path', value };
  }
  return { kind: 'unknown', value };
}

function docExists(suiteDir, value) {
  if (!fs.existsSync(suiteDir)) return true;
  if (/^0[0-5]$/.test(value)) {
    return fs.readdirSync(suiteDir).some((name) => name.startsWith(`${value}_`));
  }
  return fs.existsSync(path.join(suiteDir, value));
}

function indexStatusSegments(file, row) {
  if (path.basename(file) === 'HARNESS_ROADMAP.md') {
    return [splitRow(row.raw)[2] || ''];
  }
  // PENDING rows carry the status in a bold segment such as **Merged (#1)**.
  return [...row.raw.matchAll(/\*\*(.+?)\*\*/g)].map((match) => match[1]);
}

function checkTableWidths(text, file, add) {
  const lines = String(text || '').split('\n');
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (!/^\s*\|/.test(lines[i])) continue;
    if (!/^\s*\|[\s:|-]*-[\s:|-]*\|\s*$/.test(lines[i + 1])) continue;
    const header = splitRow(lines[i]).length;
    for (let j = i + 2; j < lines.length; j += 1) {
      if (!/^\s*\|/.test(lines[j])) break;
      const cells = splitRow(lines[j]).length;
      if (cells !== header) {
        add('C13', 'warn', file, j + 1,
          `table row has ${cells} cells but the header has ${header}`);
      }
    }
  }
}

function defaultResolver({ type, value }) {
  const args = type === 'pr'
    ? ['pr', 'view', String(value).replace(/^#/, ''), '--json', 'number']
    : ['api', `repos/{owner}/{repo}/commits/${value}`, '--jq', '.sha'];
  try {
    execFileSync('gh', args, { stdio: 'ignore', timeout: 10000 });
    return true;
  } catch {
    return null;
  }
}

function checkClaims({
  root = __dirname,
  repoRoot = path.dirname(root),
  pendingPath = path.join(path.dirname(root), 'PENDING.txt'),
  roadmapPath = path.join(root, 'HARNESS_ROADMAP.md'),
  strict = false,
  resolveRemote = false,
  resolver = defaultResolver,
} = {}) {
  const results = [];
  const add = (rule, severity, file, line, message) => {
    results.push({
      rule,
      severity: strict && severity === 'warn' ? 'fail' : severity,
      file,
      line,
      message,
    });
  };
  const relative = (file) => path.relative(repoRoot, file).split(path.sep).join('/');
  const knownIds = suiteIds(root);

  for (const { name, dir, checklist } of suiteDirs(root)) {
    const zero = read(checklist);
    const fm = frontmatter(zero);
    if (!fm) continue; // legacy suite without frontmatter

    const zeroFile = relative(checklist);
    const implPath = path.join(dir, '03_ARCHITECT_IMPLEMENTATION.md');
    const reqPath = path.join(dir, '01_ARCHITECT_REQUIREMENT.md');
    const impl = fs.existsSync(implPath) ? read(implPath) : '';
    const implFile = relative(implPath);
    const requirementsText = fs.existsSync(reqPath) ? read(reqPath) : zero;
    const requirementsFile = fs.existsSync(reqPath) ? relative(reqPath) : zeroFile;
    const status = fm.status;
    const pr = fm.pr;

    // C1 — a done suite must carry a PR and dated, non-placeholder results.
    if (status === 'done') {
      if (!pr || pr === 'null') {
        add('C1', 'fail', zeroFile, frontmatterLine(zero, 'pr'),
          'status is done but pr is not set');
      }
      const resultsTable = sectionTable(impl, /^## Results\s*\n/m);
      if (!resultsTable) {
        add('C1', 'fail', implFile, 1, 'status is done but 03 has no ## Results section');
      } else {
        const dated = resultsTable.rows.filter((row) => /^\d{4}-\d\d-\d\d$/.test(row.cells[0]));
        if (!dated.length) {
          add('C1', 'fail', implFile, resultsTable.rows[0] ? resultsTable.rows[0].line : 1,
            'status is done but 03 Results has no dated row');
        }
        for (const row of dated) {
          const rest = row.cells.slice(1);
          const allPlaceholder = rest.every((cell) => isPlaceholderCell(cell));
          const pending = rest.some((cell) => /^(?:pending|not run)$/i.test(cell.trim()));
          if (allPlaceholder || pending) {
            add('C1', 'fail', implFile, row.line,
              'status is done but 03 Results is a placeholder');
          }
        }
      }
    }

    // C2 — planned/deferred suites must not claim an implementation.
    if (['planned', 'deferred'].includes(status)) {
      if (pr && pr !== 'null') {
        add('C2', 'fail', zeroFile, frontmatterLine(zero, 'pr'),
          `status is ${status} but pr is set`);
      }
      for (const [file, text] of [[zeroFile, zero], [implFile, impl]]) {
        const prose = String(text).split('\n')
          .filter((line) => !/^\s*\|/.test(line))
          .join('\n');
        if (/\bImplementation (?:is |was |has )?merged\b/i.test(prose)) {
          add('C2', 'fail', file,
            lineOf(text, prose.match(/\bImplementation (?:is |was |has )?merged\b/i)[0]),
            `claims the implementation is merged while status is ${status}`);
        }
      }
      // The canonical Status evidence table is a claim too. A planned suite may
      // keep `pending`/`n/a`, but a checked or referenced implementation row is
      // a contradiction even when the prose is clean.
      const plannedEvidence = sectionTable(zero, /^## Status evidence\s*\n/m);
      for (const row of plannedEvidence ? plannedEvidence.rows : []) {
        if (!/implementation/i.test(row.cells[0] || '')) continue;
        const proof = row.cells[1] || '';
        const checked = isChecked(row.cells[2]);
        if (checked || (!/^pending\b/i.test(proof) && !/^n\/a\b/i.test(proof))) {
          add('C2', 'fail', zeroFile, row.line,
            `claims the implementation while status is ${status}`);
        }
      }
    }

    // C3 — a suite in review must have a PR.
    if (status === 'in_review' && (!pr || pr === 'null')) {
      add('C3', 'fail', zeroFile, frontmatterLine(zero, 'pr'),
        'status is in_review but pr is not set');
    }

    // C4 — every requirement needs a matrix row.
    const requirements = collectRequirements(requirementsText);
    const matrix = sectionTable(impl, /^#{2,3} Verification matrix[^\n]*\n/m);
    if (matrix) {
      const matrixIds = matrix.rows
        .map((row) => row.cells[0])
        .filter((id) => /^(?:FR|NFR)\d+$/.test(id));
      for (const id of requirements) {
        if (!matrixIds.includes(id)) {
          add('C4', 'fail', implFile, 1,
            `${requirementsFile} requirement ${id} has no verification-matrix row`);
        }
      }
      const seen = new Set();
      for (const row of matrix.rows) {
        const id = row.cells[0];
        if (!/^(?:FR|NFR)\d+$/.test(id)) continue;
        if (seen.has(id)) {
          add('C12', 'warn', implFile, row.line, `duplicate verification-matrix row ${id}`);
        }
        seen.add(id);
      }
    } else if (['planned', 'in_progress', 'in_review', 'done'].includes(status)
        && requirements.length) {
      add('C4', 'fail', implFile, 1, '03 is missing the canonical Verification matrix');
    }

    for (const duplicate of duplicateRequirements(requirementsText)) {
      add('C12', 'warn', requirementsFile, duplicate.line,
        `duplicate requirement ${duplicate.id}`);
    }

    // C5 — index labels must match the suite status.
    if (fm.id) {
      for (const file of [pendingPath, roadmapPath]) {
        if (!fs.existsSync(file)) continue;
        const row = indexRow(read(file), fm.id);
        if (!row) continue;
        const label = relative(file);
        const segments = indexStatusSegments(file, row);
        const planMerged = segments.some((segment) => /^Plan merged\b/i.test(segment));
        const bareMerged = segments.some((segment) => /^Merged\b/.test(segment));
        const started = segments.some((segment) => /^(?:In review|In progress|Done)\b/i.test(segment));
        if (['planned', 'deferred'].includes(status)) {
          if (bareMerged) {
            add('C5', 'fail', label, row.line,
              `${fm.id} says Merged but 00 is ${status}`);
          } else if (started) {
            add('C5', 'fail', label, row.line,
              `${fm.id} says a started status but 00 is ${status}`);
          }
        }
        if (status === 'done') {
          if (planMerged) {
            add('C5', 'fail', label, row.line,
              `${fm.id} says Plan merged but 00 is done`);
          } else if (!bareMerged) {
            add('C5', 'fail', label, row.line,
              `${fm.id} does not say Merged while 00 is done`);
          }
        }
      }
    }

    // C6 — the Status evidence table is complete and not a false green.
    const evidence = sectionTable(zero, /^## Status evidence\s*\n/m);
    if (!evidence && status === 'done') {
      add('C6', 'fail', zeroFile, 1, 'done suite is missing the Status evidence table');
    }
    for (const row of evidence ? evidence.rows : []) {
      if (row.cells[0] === 'Claim') continue;
      if (row.cells.length !== 3) {
        add('C6', 'fail', zeroFile, row.line,
          'Status evidence row must have claim, evidence and checked state');
        continue;
      }
      const [claim, proof, checkedCell] = row.cells;
      if (!claim || !proof || !checkedCell) {
        add('C6', 'fail', zeroFile, row.line, 'Status evidence row is incomplete');
        continue;
      }
      if (isChecked(checkedCell) && /^pending\b/i.test(proof)) {
        add('C6', 'fail', zeroFile, row.line,
          `claim "${claim}" is checked but evidence is pending`);
        continue;
      }

      // C8 — a path marked as existing must resolve.
      const reference = evidencePath(proof);
      if (reference && reference.kind === 'path') {
        const candidates = [
          path.join(dir, reference.value),
          path.join(repoRoot, reference.value),
        ];
        if (!candidates.some((candidate) => fs.existsSync(candidate))) {
          add('C8', 'fail', zeroFile, row.line,
            `evidence path ${reference.value} does not exist`);
        }
      } else if (reference && reference.kind === 'doc') {
        if (!docExists(dir, reference.value)) {
          add('C8', 'fail', zeroFile, row.line,
            `evidence document ${reference.value} does not exist`);
        }
      } else if (reference && reference.kind === 'pending' && reference.value !== 'pending') {
        add('C9', 'warn', zeroFile, row.line,
          `evidence path ${reference.value} is pending`);
      } else if (reference && reference.kind === 'unknown') {
        add('C9', 'warn', zeroFile, row.line,
          `unrecognised evidence syntax "${reference.value}"`);
      }

      // C11 — optional remote resolution.
      if (resolveRemote && reference && reference.kind === 'remote') {
        const remote = reference.value.match(/(?:PR\s*#|#)(\d+)/i);
        const commit = reference.value.match(/\b([0-9a-f]{7,40})\b/i);
        const target = remote
          ? { type: 'pr', value: remote[1] }
          : (commit ? { type: 'commit', value: commit[1] } : null);
        if (target && resolver(target) === null) {
          add('C11', 'warn', zeroFile, row.line,
            `could not resolve ${target.type} ${target.value}`);
        }
      }
    }

    // C7 — done suites may not keep placeholders.
    if (status === 'done') {
      if (/To be filled in when implementation starts/i.test(impl)) {
        add('C7', 'fail', implFile,
          lineOf(impl, 'To be filled in when implementation starts'),
          'done suite has a "to be filled in" placeholder');
      }
      if (/^\|\s*\|\s*\|\s*\|\s*\|\s*$/m.test(impl)) {
        add('C7', 'fail', implFile, lineOf(impl, '| | | | |'), 'done suite has an empty table row');
      }
      for (const row of matrix ? matrix.rows : []) {
        if (!/^(?:FR|NFR)\d+$/.test(row.cells[0])) continue;
        if (row.cells.slice(1).every((cell) => isPlaceholderCell(cell))) {
          add('C7', 'fail', implFile, row.line,
            `done suite has a placeholder matrix row for ${row.cells[0]}`);
        }
      }
    }

    // C10 — "one open follow-up" prose must match the register.
    const register = sectionTable(zero, /^## Deferred register[^\n]*\n/m);
    if (register) {
      const dataRows = register.rows.filter((row) => /^D\d+$/.test(row.cells[0]));
      const open = dataRows.filter((row) => /^open\b/i.test(row.cells[row.cells.length - 1] || ''));
      const claim = /(\b(?:one|two|three|four|five|six|seven|eight|nine|ten)\b|\d+)\s+open\s+follow-ups?/i
        .exec(zero);
      const quotedClaim = claim
        && /["'`\u201c\u2018]/.test(zero[claim.index - 1] || '');
      if (claim && !quotedClaim) {
        const token = claim[1].toLowerCase();
        const claimed = WORD_NUMBERS[token] || Number(token);
        if (Number.isFinite(claimed) && claimed !== open.length) {
          add('C10', 'warn', zeroFile, lineAt(zero, claim.index),
            `prose says ${claimed} open follow-up(s) but the register has ${open.length}`);
        }
      }

      // C9 — referenced follow-up tickets should exist.
      for (const row of dataRows) {
        if (row.cells.length < 6) continue;
        const followUp = row.cells[4];
        for (const match of followUp.matchAll(/\b(?:fg|bp|bt)-\d+\b/g)) {
          if (!knownIds.has(match[0])) {
            add('C9', 'warn', zeroFile, row.line,
              `follow-up ${match[0]} is not a known suite`);
          }
        }
      }
    }

    // C13 — table shape drift.
    checkTableWidths(zero, zeroFile, add);
    checkTableWidths(impl, implFile, add);
  }

  const failures = results.filter((result) => result.severity === 'fail');
  const warnings = results.filter((result) => result.severity === 'warn');
  return {
    ok: failures.length === 0,
    results,
    failures,
    warnings,
  };
}

function parseArgs(argv) {
  const options = { strict: false, resolveRemote: false, json: false };
  for (const arg of argv) {
    if (arg === '--strict') options.strict = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--resolve-remote') options.resolveRemote = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else {
      process.stderr.write(`Unknown argument: ${arg}\n`);
      process.exitCode = 2;
      return null;
    }
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options) return;
  if (options.help) {
    process.stdout.write(
      'Usage: node planning/check-claims.js [--strict] [--json] [--resolve-remote]\n'
    );
    return;
  }
  let report;
  try {
    report = checkClaims(options);
  } catch (error) {
    process.stderr.write(`check-claims: ${error.message}\n`);
    process.exitCode = 2;
    return;
  }
  if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    for (const result of report.results) {
      process.stdout.write(`${result.file}:${result.line}: ${result.rule} ${result.severity}: ${result.message}\n`);
    }
    process.stdout.write(
      `Claim check ${report.ok ? 'passed' : 'failed'}`
        + ` (${report.failures.length} failure(s), ${report.warnings.length} warning(s)).\n`
    );
  }
  process.exitCode = report.ok ? 0 : 1;
}

if (require.main === module) main();

module.exports = { checkClaims, RULES };
