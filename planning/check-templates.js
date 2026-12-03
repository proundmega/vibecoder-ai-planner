#!/usr/bin/env node
/*
 * Checks that the planning templates stay small and keep their canonical
 * sections. This is a template check, not a suite check; check-planning.js
 * still validates migrated suites.
 */
const fs = require('fs');
const path = require('path');

const ROOT = process.env.TEMPLATES_ROOT || __dirname;
const failures = [];

function hasRequired(text, required) {
  if (required.startsWith('## ')) {
    const heading = required.slice(3).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`^##\\s+${heading}(?:\\s|$)`, 'm').test(text);
  }
  return text.includes(required);
}

const templates = [
  {
    name: '00',
    file: '00_ARCHITECT_CHECKLIST.md',
    maxLines: 90,
    required: [
      'template: full',
      'risk:',
      '## Readiness gate',
      '## Status evidence',
      '## Deferred register (canonical)',
      '## Completion gate',
    ],
  },
  {
    name: '01',
    file: '01_ARCHITECT_REQUIREMENT.md',
    maxLines: 85,
    required: ['## Assumptions', '## Functional requirements', '## Change impact'],
  },
  {
    name: '02',
    file: '02_ARCHITECT_DESIGN.md',
    maxLines: 110,
    required: ['## Current state', '## Failure modes and recovery', '## Security considerations'],
  },
  {
    name: '03',
    file: '03_ARCHITECT_IMPLEMENTATION.md',
    maxLines: 80,
    required: ['## Verification matrix', '## Review record', '## Results'],
  },
  {
    name: '04',
    file: '04_SPECIFICATION.md',
    maxLines: 95,
    required: ['## File operations', '## Test expectations'],
  },
  {
    name: '05',
    file: '05_RUNBOOK.md',
    maxLines: 65,
    required: ['## Health signals', '## Recover', '## Rollback'],
  },
  {
    name: 'light 00',
    file: path.join('lightweight', '00_ARCHITECT_CHECKLIST.md'),
    maxLines: 90,
    required: [
      'template: light',
      'risk:',
      '## Requirements',
      '## Assumptions',
      '## Change impact',
      '## Readiness gate',
      '## Status evidence',
      '## Deferred register (canonical)',
      '## Completion gate',
    ],
  },
  {
    name: 'light 03',
    file: path.join('lightweight', '03_ARCHITECT_IMPLEMENTATION.md'),
    maxLines: 50,
    required: ['## Verification matrix', '## Review record', '## Results'],
  },
];

for (const template of templates) {
  const file = path.join(ROOT, template.file);
  if (!fs.existsSync(file)) {
    failures.push(`${template.name}: missing ${template.file}`);
    continue;
  }
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.replace(/\r?\n$/, '').split('\n').length;
  if (lines > template.maxLines) {
    failures.push(
      `${template.name}: ${lines} lines (limit ${template.maxLines}); delete a section or link to another doc`
    );
  }
  for (const heading of template.required) {
    if (!hasRequired(text, heading)) {
      failures.push(`${template.name}: missing required section ${heading}`);
    }
  }
}

if (failures.length) {
  console.error(`Planning template check failed (${failures.length}):`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(`Planning template check passed for ${templates.length} template(s).`);
