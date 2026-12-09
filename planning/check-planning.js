#!/usr/bin/env node
/*
 * Checks that planning suites follow the single-source and review rules in
 * README.md. Legacy suites (no YAML frontmatter in 00) are skipped so the
 * historical backlog does not fail.
 */
const fs = require('fs');
const path = require('path');
const {
  read,
  frontmatter,
  collectRequirements,
  section,
  indexRow,
} = require('./lib/planning');

const ROOT = process.env.PLANNING_ROOT || __dirname;
const SKIP = new Set(['DONE', 'archived', 'lightweight']);
const STARTED = new Set(['in_progress', 'in_review', 'done']);
const failures = [];
const checked = [];
const legacy = [];

/** Remove inline code spans, including multi-backtick delimiters. */
function stripInlineCode(line) {
  let prose = '';
  let i = 0;
  while (i < line.length) {
    if (line[i] !== '`') {
      prose += line[i];
      i += 1;
      continue;
    }
    let run = 0;
    while (line[i + run] === '`') run += 1;
    const marker = '`'.repeat(run);
    let close = line.indexOf(marker, i + run);
    while (close !== -1) {
      let closeRun = 0;
      while (line[close + closeRun] === '`') closeRun += 1;
      if (closeRun === run) break;
      close = line.indexOf(marker, close + closeRun);
    }
    if (close === -1) {
      prose += line.slice(i);
      break;
    }
    prose += ' ';
    i = close + run;
  }
  return prose;
}

/**
 * fg-49: find `{{...}}` placeholders in prose. Fenced blocks, inline code and
 * the Results section are examples/history, not unresolved facts.
 */
function unresolvedPlaceholders(text) {
  const hits = [];
  let fence = null;
  let inResults = false;
  const lines = String(text || '').split('\n');
  lines.forEach((line, index) => {
    if (fence) {
      const close = line.match(/^ {0,3}(`{3,}|~{3,})\s*$/);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
        fence = null;
      }
      return;
    }
    const open = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (open) {
      fence = { char: open[1][0], length: open[1].length };
      return;
    }
    if (/^##\s+Results\s*$/.test(line.trim())) {
      inResults = true;
      return;
    }
    if (inResults) {
      if (/^##\s+/.test(line.trim())) inResults = false;
      else return;
    }
    const prose = stripInlineCode(line);
    for (const match of prose.matchAll(/\{\{[^{}\n]+\}\}/g)) {
      hits.push({ line: index + 1, token: match[0] });
    }
  });
  return hits;
}

const suiteIds = new Map();

function scanSuiteIds(base, prefix = '') {
  if (!fs.existsSync(base)) return;
  for (const name of fs.readdirSync(base)) {
    const dir = path.join(base, name);
    if (!fs.statSync(dir).isDirectory()) continue;
    const dirChecklist = path.join(dir, '00_ARCHITECT_CHECKLIST.md');
    if (!fs.existsSync(dirChecklist)) continue;
    const fm = frontmatter(read(dirChecklist));
    if (!fm || !fm.id) continue;
    const label = `${prefix}${name}`;
    const previous = suiteIds.get(fm.id);
    if (previous) {
      failures.push(`duplicate suite id ${fm.id}: ${previous} and ${label}`);
    } else {
      suiteIds.set(fm.id, label);
    }
  }
}

scanSuiteIds(ROOT);
scanSuiteIds(path.join(ROOT, 'DONE'), 'DONE/');
scanSuiteIds(path.join(ROOT, 'archived'), 'archived/');

for (const name of fs.readdirSync(ROOT)) {
  const dir = path.join(ROOT, name);
  if (SKIP.has(name) || !fs.statSync(dir).isDirectory()) continue;
  const checklist = path.join(dir, '00_ARCHITECT_CHECKLIST.md');
  if (!fs.existsSync(checklist)) continue;

  const zero = read(checklist);
  const fm = frontmatter(zero);
  if (!fm) {
    legacy.push(name); // reported, never scanned for placeholders
    continue;
  }
  checked.push(name);

  const fail = (msg) => failures.push(`${name}: ${msg}`);
  const status = fm.status;
  const pr = fm.pr;
  const implementationPath = path.join(dir, '03_ARCHITECT_IMPLEMENTATION.md');
  const requirementPath = path.join(dir, '01_ARCHITECT_REQUIREMENT.md');
  const implementation = fs.existsSync(implementationPath)
    ? read(implementationPath)
    : '';
  const requirement = fs.existsSync(requirementPath)
    ? read(requirementPath)
    : '';
  const template = fm.template || (requirement ? 'full' : 'light');

  if (fm.template && !['light', 'full'].includes(fm.template)) {
    fail('00 template must be light or full');
  }
  if (fm.risk && !['low', 'medium', 'high'].includes(fm.risk)) {
    fail('00 risk must be low, medium or high');
  }
  if (template === 'full' && !requirement) {
    fail('full suite is missing 01_ARCHITECT_REQUIREMENT.md');
  }
  if (template === 'full' && !fs.existsSync(path.join(dir, '02_ARCHITECT_DESIGN.md'))) {
    fail('full suite is missing 02_ARCHITECT_DESIGN.md');
  }
  if (template === 'light' && requirement) {
    fail('light suite must not include 01_ARCHITECT_REQUIREMENT.md');
  }
  if (template === 'light' && fs.existsSync(path.join(dir, '02_ARCHITECT_DESIGN.md'))) {
    fail('light suite must not include 02_ARCHITECT_DESIGN.md');
  }
  if (template === 'light') {
    for (const heading of ['## Assumptions', '## Change impact']) {
      const body = section(zero, new RegExp(`^${heading}\\s*\\n`, 'm'));
      if (body === null || !body.trim()) {
        fail(`light 00 is missing or has an empty ${heading.slice(3)} section`);
      }
    }
  }

  if (!/^[a-z]{2}-\d+$/.test(fm.id || '')) fail('00 frontmatter is missing a valid id');
  if (!/^(planned|in_progress|in_review|done|deferred|cancelled)$/.test(status || '')) {
    fail('00 frontmatter is missing a valid status');
  }
  if (!/^## Deferred register \(canonical\)/m.test(zero)) {
    fail('00 is missing the canonical Deferred register');
  }
  if ((zero.match(/^## Deferred register \(canonical\)/gm) || []).length > 1) {
    fail('00 has more than one Deferred register');
  }

  // fg-49 scopes the scan (and the other per-document checks) to 00–05.
  const docs = fs.readdirSync(dir).filter((f) => /^0[0-5]_.*\.md$/.test(f));
  if (STARTED.has(status)) {
    for (const file of docs) {
      for (const hit of unresolvedPlaceholders(read(path.join(dir, file)))) {
        fail(`${file}:${hit.line}: unresolved placeholder ${hit.token}`);
      }
    }
  }
  for (const file of docs) {
    if (file === '00_ARCHITECT_CHECKLIST.md') continue;
    const text = read(path.join(dir, file));
    if (/^## Pending Scope Items/m.test(text)) {
      fail(`${file} still has a legacy Pending Scope section; link to 00 instead`);
    }
    if (/^\s*(?:[-*]\s*)?\*\*Status:?\*\*/m.test(text)) {
      fail(`${file} carries a Status line; status lives in 00 frontmatter`);
    }
  }

  if (!implementation) {
    fail('03_ARCHITECT_IMPLEMENTATION.md is missing');
  } else {
    const requirements = collectRequirements(template === 'light' ? zero : requirement);
    if (template === 'light' && !requirements.length) {
      fail('light 00 has no numbered FR*/NFR* requirements');
    }
    const matrix = section(implementation, /^#{2,3} Verification matrix[^\n]*\n/m);
    if (matrix !== null) {
      const matrixIds = new Set(
        [...matrix.matchAll(/^\|\s*((?:FR|NFR)\d+)\s*\|/gm)].map((m) => m[1])
      );
      for (const id of requirements) {
        if (!matrixIds.has(id)) fail(`03 verification matrix is missing ${id}`);
      }
    } else if (['planned', 'in_progress', 'in_review'].includes(status)) {
      fail('03 is missing the canonical Verification matrix');
    }

    if (status === 'done') {
      if (!pr || pr === 'null') fail('status is done but pr is not set');
      if (!/^## Status evidence/m.test(zero)) {
        fail('done suite is missing the Status evidence table');
      }
      const results = section(implementation, /^## Results\s*\n/m);
      if (results === null) {
        fail('status is done but 03 has no ## Results section');
      } else {
        const dated = results
          .split('\n')
          .filter((line) => /^\|\s*\d{4}-\d\d-\d\d\s*\|/.test(line));
        if (!dated.length) fail('status is done but 03 Results has no dated row');
        if (dated.some((line) => /Not run|—\s*\|\s*—\s*\|\s*—/.test(line))) {
          fail('status is done but 03 Results is a placeholder');
        }
      }
      if (/To be filled in when implementation starts/i.test(implementation)) {
        fail('done suite has a "to be filled in" placeholder in 03');
      }
      if (/^\|\s*\|\s*\|\s*\|\s*\|\s*$/m.test(implementation)) {
        fail('done suite has an empty table row in 03');
      }
    }

    if (['planned', 'deferred'].includes(status)) {
      if (pr && pr !== 'null') fail(`status is ${status} but pr is set`);
      for (const [file, text] of [['00', zero], ['03', implementation]]) {
        const prose = text
          .split('\n')
          .filter((line) => !/^\s*\|/.test(line))
          .join('\n');
        if (/\bImplementation (?:is |was |has )?merged\b/i.test(prose)) {
          fail(`${file} claims the implementation is merged while status is ${status}`);
        }
      }
    }

    if (status === 'in_review' && (!pr || pr === 'null')) {
      fail('status is in_review but pr is not set');
    }
  }

  if (requirement) {
    const ids = collectRequirements(requirement);
    if (!ids.length) fail('01 has no numbered FR*/NFR* requirements');
  }

  if (fm.id) {
    for (const file of [
      path.join(ROOT, '..', 'PENDING.txt'),
      path.join(ROOT, 'HARNESS_ROADMAP.md'),
    ]) {
      if (!fs.existsSync(file)) continue;
      const label = path.basename(file);
      const row = indexRow(read(file), fm.id);
      if (!row) continue;
      if (['planned', 'deferred'].includes(status)) {
        if (/\bMerged \(#\d+\)/.test(row.raw) && !/\bPlan merged\b/i.test(row.raw)) {
          fail(`${label} marks ${fm.id} as Merged but 00 is ${status}`);
        }
      }
      if (status === 'done') {
        if (/\bPlan merged\b/i.test(row.raw)) {
          fail(`${label} marks ${fm.id} as Plan merged but 00 is done`);
        }
        if (/\bPlanned\b/.test(row.raw) && !/\bMerged\b/.test(row.raw)) {
          fail(`${label} marks ${fm.id} as Planned but 00 is done`);
        }
      }
    }
  }
}

if (failures.length) {
  console.error(`Planning check failed (${failures.length}):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

if (legacy.length) {
  console.log(`Planning check: ${legacy.length} legacy suite(s) skipped by the placeholder scan.`);
}
console.log(`Planning check passed for ${checked.length} migrated suite(s).`);
