#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Normalize generated API artifact text: replace any trailing whitespace-only
 * lines with exactly one final newline. Internal blank lines are untouched.
 */
function normalizeGeneratedText(text) {
  const lines = String(text).split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') {
    lines.pop();
  }
  return `${lines.join('\n')}\n`;
}

function normalizeDirectory(root) {
  let changed = 0;
  const entries = fs.readdirSync(root, { withFileTypes: true });
  for (const entry of entries) {
    const target = path.join(root, entry.name);
    if (entry.isDirectory()) {
      changed += normalizeDirectory(target);
    } else if (entry.isFile()) {
      const before = fs.readFileSync(target, 'utf8');
      const after = normalizeGeneratedText(before);
      if (after !== before) {
        fs.writeFileSync(target, after);
        changed += 1;
      }
    }
  }
  return changed;
}

if (require.main === module) {
  const root = path.resolve(__dirname, '../src/api/generated');
  const changed = normalizeDirectory(root);
  process.stdout.write(`Normalized ${changed} generated API file(s).\n`);
}

module.exports = { normalizeGeneratedText, normalizeDirectory };
