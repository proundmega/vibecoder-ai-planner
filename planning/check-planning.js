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
  splitRow,
} = require('./lib/planning');

const ROOT = process.env.PLANNING_ROOT || __dirname;
const SKIP = new Set(['DONE', 'archived', 'lightweight']);
const STARTED = new Set(['in_progress', 'in_review', 'done']);
const failures = [];
const checked = [];
const legacy = [];
const reported = [];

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
 * fg-49/fg-50: lines of prose outside fenced blocks, inline code and the
 * Results section. Examples and history are not unresolved facts.
 */
function proseLines(text) {
  const kept = [];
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
    kept.push({ line: index + 1, text: stripInlineCode(line) });
  });
  return kept;
}

/** fg-49: `{{...}}` placeholders in prose. */
function unresolvedPlaceholders(text) {
  const hits = [];
  for (const { line, text: prose } of proseLines(text)) {
    for (const match of prose.matchAll(/\{\{[^{}\n]+\}\}/g)) {
      hits.push({ line, token: match[0] });
    }
  }
  return hits;
}

/** fg-50: retired model/routing wording in prose. */
const RETIRED = /\b(?:IPEE|small models?|7[Bb]|14[Bb]|34[Bb]|target models?)\b/gi;

function retiredTerms(text) {
  const hits = [];
  for (const { line, text: prose } of proseLines(text)) {
    for (const match of prose.matchAll(RETIRED)) {
      hits.push({ line, term: match[0] });
    }
  }
  return hits;
}

/**
 * fg-50 FR5: find an index row in either format — the detailed
 * `| **fg-1** | path | ...` row and the short `| 8 | **fg-1** — title |` row.
 * Emphasis may be stacked (`~~**fg-1**~~`) when a closed row is kept.
 */
function indexRowAny(text, id) {
  const escaped = String(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    `^\\|\\s*(?:\\d+\\s*\\|\\s*)?(?:(?:\\*\\*|~~))*\\s*${escaped}(?=[\\s|*~—–-])`,
    'm'
  );
  const match = String(text || '').match(re);
  if (!match) return null;
  const start = String(text).lastIndexOf('\n', match.index) + 1;
  const end = String(text).indexOf('\n', match.index);
  return { raw: String(text).slice(start, end === -1 ? undefined : end) };
}

/** Coarse category of a status-like index label. */
function indexCategory(text) {
  const value = String(text || '');
  if (/\bPlan merged\b/i.test(value)) return 'plan_merged';
  // A multi-slice suite is still in progress even when earlier slices merged.
  if (/\bSlices?\b[^|]*\bmerged\b/i.test(value)) return 'in_progress';
  if (/\bMerged \(#\d+/.test(value)) return 'merged';
  if (/\bIn review\b/i.test(value)) return 'in_review';
  if (/\bIn progress\b/i.test(value)) return 'in_progress';
  if (/\bDone\b|\bComplete\b/i.test(value)) return 'done';
  if (/\bDeferred\b/i.test(value)) return 'deferred';
  if (/\bPlanned\b/i.test(value)) return 'planned';
  return null;
}

/** Status-like label in an index row, ignoring the description prose. */
function indexLabel(row) {
  const cells = splitRow(row.raw);
  const candidates = [];
  if (cells[2]) candidates.push(cells[2]);
  for (const bold of row.raw.match(/\*\*([^*]+)\*\*/g) || []) {
    candidates.push(bold.replace(/\*\*/g, ''));
  }
  if (cells.length) candidates.push(cells[cells.length - 1]);
  candidates.push(row.raw);
  for (const candidate of candidates) {
    const category = indexCategory(candidate);
    if (category) {
      return {
        category,
        text: candidate.replace(/\*\*|~~/g, '').trim(),
      };
    }
  }
  return null;
}

const ALLOWED_LABELS = {
  planned: ['planned', 'plan_merged'],
  deferred: ['deferred', 'plan_merged'],
  in_progress: ['in_progress', 'plan_merged'],
  in_review: ['in_review', 'plan_merged'],
  done: ['merged', 'done'],
};

/** Directory cell of an index row, or null for the short format. */
function indexPath(row) {
  const cells = splitRow(row.raw);
  const cell = cells.find((c) => /^`?(?:DONE\/)?(?:fg|bp|bt)-[0-9][\w-]*`?$/.test(c.trim()));
  return cell ? cell.trim().replace(/`/g, '') : null;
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

// fg-50 FR3: the root 00–05 templates must not teach retired wording.
for (const file of fs.readdirSync(ROOT).filter((f) => /^0[0-5]_.*\.md$/.test(f))) {
  for (const hit of retiredTerms(read(path.join(ROOT, file)))) {
    failures.push(`planning/${file}:${hit.line}: retired wording "${hit.term}"`);
  }
}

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
  // fg-50 FR1: a done suite belongs in DONE/, never in the active root.
  if (status === 'done') {
    fail('status is done but the suite is not under planning/DONE/; move it');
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
      const text = read(path.join(dir, file));
      for (const hit of unresolvedPlaceholders(text)) {
        fail(`${file}:${hit.line}: unresolved placeholder ${hit.token}`);
      }
      // fg-50 FR3: started suites must not carry retired model/routing wording.
      for (const hit of retiredTerms(text)) {
        fail(`${file}:${hit.line}: retired wording "${hit.term}"`);
      }
    }
  }
  for (const file of docs) {
    const text = read(path.join(dir, file));
    if (file !== '00_ARCHITECT_CHECKLIST.md' && /^## Pending Scope Items/m.test(text)) {
      fail(`${file} still has a legacy Pending Scope section; link to 00 instead`);
    }
    // fg-50 FR4: status lives in the YAML frontmatter, not a legacy
    // `**Status**` line (inline/fenced examples are exempt).
    for (const { line, text: prose } of proseLines(text)) {
      if (/^\s*(?:[-*]\s*)?\*\*Status:?\*\*/.test(prose)) {
        fail(`${file}:${line}: legacy Status line; status lives in 00 YAML frontmatter`);
      }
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
    const missing = [];
    for (const file of [
      path.join(ROOT, '..', 'PENDING.txt'),
      path.join(ROOT, 'HARNESS_ROADMAP.md'),
    ]) {
      if (!fs.existsSync(file)) continue;
      const label = path.basename(file);
      const row = indexRowAny(read(file), fm.id);
      if (!row) {
        // fg-50 FR5: a missing row is reported, not fatal (the suite may be
        // new); a label or path mismatch is fatal.
        missing.push(label);
        continue;
      }
      const rowPath = indexPath(row);
      if (rowPath) {
        const inDone = rowPath.startsWith('DONE/');
        if (status === 'done' && !inDone) {
          fail(`${label} row for ${fm.id} is not under DONE/ while 00 is done`);
        }
        if (status !== 'done' && inDone) {
          fail(`${label} row for ${fm.id} is under DONE/ while 00 is ${status}`);
        }
      }
      // fg-50 FR5: the row label must not contradict the 00 status.
      const rowLabel = indexLabel(row);
      const allowed = ALLOWED_LABELS[status];
      if (rowLabel && allowed && !allowed.includes(rowLabel.category)) {
        fail(`${label} marks ${fm.id} as "${rowLabel.text}" but 00 is ${status}`);
      }
    }
    if (missing.length) {
      reported.push(`${name} has no index row in ${missing.join(' or ')}`);
    }
  }
}

if (reported.length) {
  console.log(
    `Planning check: ${reported.length} migrated suite(s) without an index row: ${reported.join('; ')}`
  );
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
