const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../../..');

function read(relative) {
  return fs.readFileSync(path.join(ROOT, relative), 'utf8');
}

describe('retired configuration cleanup', () => {
  it('does not ship the retired enrollment feature flag in live code or config', () => {
    for (const file of [
      'docker-compose.yml',
      'docker-compose.override.yml',
      'docker-compose.test.yml',
      'docker-compose.e2e.yml',
      'backend/.env.example',
      'README.md',
      'agent/ENROLLMENT.md',
      'planning/DONE/fg-54-agent-fleet/05_RUNBOOK.md',
      'backend/src/api/agentNodes.js',
      'backend/src/api/agentEnrollmentGate.js',
    ]) {
      expect(read(file)).not.toContain('AGENT_ENROLLMENT_ENABLED');
    }
  });

  it('does not document the retired legacy retry alias or dead expiry/pool settings', () => {
    for (const file of [
      'README.md',
      'backend/.env.example',
      'agent/.env.example',
      'agent/src/main/java/com/vibecode/agent/harness/HarnessTicketProcessor.java',
    ]) {
      const text = read(file);
      expect(text).not.toContain('HARNESS_MAX_ATTEMPTS');
      expect(text).not.toContain('TOKEN_EXPIRY_HOURS');
      expect(text).not.toContain('POOL_AGENT_KEY_EXPIRY_DAYS');
    }
  });

  it('documents the effective JWT expiry setting and keeps enrollment transport protection', () => {
    for (const file of ['README.md', 'backend/.env.example']) {
      expect(read(file)).toContain('TOKEN_EXPIRY_MINUTES');
    }
    expect(read('backend/.env.example')).toMatch(/^TOKEN_EXPIRY_MINUTES=30$/m);
    expect(read('README.md')).toMatch(/\| `TOKEN_EXPIRY_MINUTES` \|.*`30` \|/);
    const gate = read('backend/src/api/agentEnrollmentGate.js');
    expect(gate).toContain('requireSecureTransport');
    expect(gate).not.toContain('enrollmentEnabled');
  });
});
