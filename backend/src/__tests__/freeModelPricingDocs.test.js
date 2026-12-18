const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '../../..');

function readRepoFile(relative) {
  return fs.readFileSync(path.join(REPO_ROOT, relative), 'utf8');
}

function isExcludedFromRetiredModelScan(file) {
  return file === 'backend/src/migrations/052_harness_budgets.sql'
    || file.startsWith('planning/')
    || file.startsWith('backend/src/__tests__/')
    || file.startsWith('agent/src/test/')
    || file.startsWith('frontend/src/__tests__/')
    || file.startsWith('frontend/cypress/')
    || file === 'backend/src/__tests__/freeModelPricingDocs.test.js';
}

describe('fg-143 free model pricing docs (FR3)', () => {
  test('FR3 env examples document subq-savant-1.4-free as the current free route', () => {
    const rootExample = readRepoFile('.env.example');
    const agentExample = readRepoFile('agent/.env.example');
    expect(rootExample).toContain('subq-savant-1.4-free');
    expect(rootExample).not.toContain('beam-free');
    expect(agentExample).toContain('subq-savant-1.4-free');
    expect(agentExample).not.toContain('beam-free');
  });

  test('FR3 no tracked non-test default config or active code selects the retired model', () => {
    const files = execFileSync('git', ['ls-files'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).split('\n').filter(Boolean);
    const scanExtensions = /\.(?:js|ts|java|yml|yaml|example|md|sh|json|conf)$/;
    const findings = [];
    for (const file of files) {
      if (!scanExtensions.test(file) || isExcludedFromRetiredModelScan(file)) continue;
      const lines = readRepoFile(file).split('\n');
      lines.forEach((line, index) => {
        if (!line.includes('beam-free')) return;
        const trimmed = line.trim();
        if (/^(?:\/\/|#|\*|\/\*)/.test(trimmed)) return;
        findings.push(`${file}:${index + 1}`);
      });
    }
    expect(findings).toEqual([]);
  });
});
