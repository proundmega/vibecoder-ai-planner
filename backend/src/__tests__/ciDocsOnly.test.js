const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SCRIPT = path.resolve(__dirname, '../../../scripts/ci-docs-only.sh');

function classify(paths) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-docs-only-'));
  const file = path.join(dir, 'changed-files');
  fs.writeFileSync(file, paths.length ? `${paths.join('\n')}\n` : '', 'utf8');
  try {
    return execFileSync('bash', [SCRIPT, file], {
      encoding: 'utf8',
      timeout: 10000,
    }).trim();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('ci-docs-only classifier (bp-136)', () => {
  it('treats planning and root docs as docs-only', () => {
    expect(classify([
      'planning/bp-136-docs-only-ci-fastpath/00_ARCHITECT_CHECKLIST.md',
      'planning/THREE_WORKER_PLANS.md',
      'PENDING.txt',
      'planning/HARNESS_ROADMAP.md',
      'AGENTS.md',
      'architecture/system-design.md',
      'ai/CODING.md',
    ])).toBe('docs');
  });

  it('requires the full pipeline for code, CI, scripts and mixed changes', () => {
    expect(classify(['backend/src/index.js'])).toBe('full');
    expect(classify(['Jenkinsfile'])).toBe('full');
    expect(classify(['scripts/ci-docs-only.sh'])).toBe('full');
    expect(classify([
      'planning/bp-136-docs-only-ci-fastpath/00_ARCHITECT_CHECKLIST.md',
      'frontend/src/App.vue',
    ])).toBe('full');
  });

  it('requires the full pipeline for planning scripts and unknown root files', () => {
    expect(classify(['planning/check-planning.js'])).toBe('full');
    expect(classify(['planning/README.md', 'docker-compose.yml'])).toBe('full');
    expect(classify(['SOMETHING.md'])).toBe('full');
  });

  it('requires the full pipeline for docs asserted by tests', () => {
    expect(classify(['README.md'])).toBe('full');
    expect(classify([
      'planning/DONE/fg-35-github-app-credentials/05_RUNBOOK.md',
    ])).toBe('full');
    expect(classify([
      'planning/DONE/bp-135-ci-docker-resource-cleanup/05_RUNBOOK.md',
    ])).toBe('full');
  });

  it('fails closed for an empty list', () => {
    expect(classify([])).toBe('full');
  });
});
