/*
 * fg-48: shared parsing helpers for the planning CLIs.
 *
 * Keep this module deterministic and dependency-free. `check-planning.js` and
 * `check-claims.js` both consume it so the two commands agree on frontmatter,
 * tables, sections, requirement IDs and index rows.
 */
const fs = require('fs');
const path = require('path');

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

function frontmatter(text) {
  const match = text.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return null;
  const values = {};
  for (const line of match[1].split('\n')) {
    const entry = line.match(/^([a-z_]+):\s*(.*)$/);
    if (!entry) continue;
    values[entry[1]] = entry[2]
      .replace(/\s+#.*$/, '')
      .trim()
      .replace(/^["']|["']$/g, '');
  }
  return values;
}

function collectRequirements(text) {
  const clean = String(text || '').replace(/```[\s\S]*?```/g, '');
  const ids = new Set();
  for (const m of clean.matchAll(/^\|\s*((?:FR|NFR)\d+)\s*\|/gm)) ids.add(m[1]);
  for (const m of clean.matchAll(/^\s*-\s*\*\*((?:FR|NFR)\d+)\b/gm)) ids.add(m[1]);
  for (const m of clean.matchAll(/^#{2,4}\s*((?:FR|NFR)\d+)\b/gm)) ids.add(m[1]);
  for (const m of clean.matchAll(/^\s*\*\*((?:FR|NFR)\d+)\b/gm)) ids.add(m[1]);
  return [...ids];
}

/** Returns the body after `heading`, or null when it is absent. */
function section(text, heading) {
  const match = text.match(heading);
  if (!match) return null;
  const start = match.index + match[0].length;
  const rest = text.slice(start);
  const next = rest.search(/^## /m);
  return next === -1 ? rest : rest.slice(0, next);
}

/** 1-based line number for a character offset. */
function lineAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

/**
 * Split one Markdown table row into trimmed cells. Escaped pipes (`\|`) and
 * pipes inside an inline code span do not split a cell; a leading/trailing
 * pipe is ignored.
 */
function splitRow(line) {
  const value = String(line || '').trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells = [];
  let cell = '';
  let inCode = false;
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    if (char === '\\' && value[i + 1] === '|') {
      cell += '|';
      i += 1;
      continue;
    }
    if (char === '`') {
      inCode = !inCode;
      cell += char;
      continue;
    }
    if (char === '|' && !inCode) {
      cells.push(cell.trim());
      cell = '';
      continue;
    }
    cell += char;
  }
  cells.push(cell.trim());
  return cells;
}

/** A Markdown separator row has only `:?-{3,}:?` cells. */
function isSeparatorRow(line) {
  if (!/^\s*\|/.test(line)) return false;
  const cells = splitRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

/**
 * Split a Markdown table body into rows with their 1-based line numbers.
 * Header and separator rows are skipped. Cells are trimmed and unescaped.
 */
function tableRows(body, startLine = 1) {
  const rows = [];
  const lines = String(body || '').split('\n');
  lines.forEach((line, offset) => {
    if (!/^\s*\|/.test(line)) return;
    // Only a real separator is skipped; empty/dash data rows stay visible so
    // the claim rules can reject them.
    if (isSeparatorRow(line)) return;
    rows.push({ line: startLine + offset, raw: line, cells: splitRow(line) });
  });
  return rows;
}

/** Find a section and its table rows in one call. */
function sectionTable(text, heading) {
  const body = section(text, heading);
  if (body === null) return null;
  const match = String(text).match(heading);
  const headingLine = match ? lineAt(text, match.index) : 1;
  return {
    body,
    rows: tableRows(body, headingLine + 1),
  };
}

/** Return the single index row for `id` with its line number, or null. */
function indexRow(text, id) {
  const escaped = String(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^\\|\\s*(?:\\*\\*|~~)?\\s*${escaped}\\s*(?:\\*\\*|~~)?\\s*\\|`, 'm');
  const match = String(text || '').match(re);
  if (!match) return null;
  const start = String(text).lastIndexOf('\n', match.index) + 1;
  const end = String(text).indexOf('\n', match.index);
  return {
    line: lineAt(text, match.index),
    raw: String(text).slice(start, end === -1 ? undefined : end),
  };
}

/** Direct child suite directories that carry a 00 checklist. */
function suiteDirs(root, skip = new Set(['DONE', 'archived', 'lightweight', 'fixtures', 'lib'])) {
  const dirs = [];
  if (!fs.existsSync(root)) return dirs;
  for (const name of fs.readdirSync(root)) {
    if (skip.has(name)) continue;
    const dir = path.join(root, name);
    if (!fs.statSync(dir).isDirectory()) continue;
    const checklist = path.join(dir, '00_ARCHITECT_CHECKLIST.md');
    if (!fs.existsSync(checklist)) continue;
    dirs.push({ name, dir, checklist });
  }
  return dirs;
}

/** Map of every suite id to its directory label (root, DONE, archived). */
function suiteIds(root) {
  const ids = new Map();
  const add = (base, label) => {
    if (!fs.existsSync(base)) return;
    for (const name of fs.readdirSync(base)) {
      const dir = path.join(base, name);
      if (!fs.statSync(dir).isDirectory()) continue;
      const checklist = path.join(dir, '00_ARCHITECT_CHECKLIST.md');
      if (!fs.existsSync(checklist)) continue;
      const fm = frontmatter(read(checklist));
      // Legacy suites may have no frontmatter; their directory prefix is
      // still a valid follow-up reference (for example fg-31).
      const prefix = name.match(/^((?:fg|bp|bt)-\d+)/);
      const id = (fm && fm.id) || (prefix ? prefix[1] : null);
      if (!id) continue;
      const previous = ids.get(id);
      if (!previous) ids.set(id, `${label}${name}`);
      else if (previous !== `${label}${name}`) ids.set(id, `${previous},${label}${name}`);
    }
  };
  add(root, '');
  add(path.join(root, 'DONE'), 'DONE/');
  add(path.join(root, 'archived'), 'archived/');
  return ids;
}

module.exports = {
  read,
  frontmatter,
  collectRequirements,
  section,
  lineAt,
  splitRow,
  isSeparatorRow,
  tableRows,
  sectionTable,
  indexRow,
  suiteDirs,
  suiteIds,
};
