const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../../..');

function exists(relative) {
  return fs.existsSync(path.join(ROOT, relative));
}

function read(relative) {
  return fs.readFileSync(path.join(ROOT, relative), 'utf8');
}

describe('retired legacy reviewer cleanup (fg-157)', () => {
  test('FR1/NFR2 retired rollout flags are absent from live config and docs', () => {
    const files = [
      'agent/docker-compose.yml',
      'agent/docker-compose.remote.yml.example',
      'agent/docker-compose.sandbox.yml',
      '.env.example',
      'agent/.env.example',
      'README.md',
      'AGENTS.md',
      'agent/README.md',
      'planning/DONE/fg-140-jenkins-ci-integration/05_RUNBOOK.md',
    ];
    for (const file of files) {
      const text = read(file);
      expect([file, text.includes('REVIEW_HARNESS_MODE')]).toEqual([file, false]);
      expect([file, text.includes('REVIEW_LEGACY_SHADOW')]).toEqual([file, false]);
    }
  });

  test('FR2/NFR2 legacy Reviewer and direct provider classes and tests are removed', () => {
    for (const file of [
      'agent/src/main/java/com/vibecode/agent/harness/ReviewMode.java',
      'agent/src/main/java/com/vibecode/agent/service/ReviewProcessor.java',
      'agent/src/main/java/com/vibecode/agent/service/AiProvider.java',
      'agent/src/main/java/com/vibecode/agent/service/ClaudeProvider.java',
      'agent/src/main/java/com/vibecode/agent/service/OpenAiProvider.java',
      'agent/src/main/java/com/vibecode/agent/service/OpenAiCompatibleProvider.java',
      'agent/src/test/java/com/vibecode/agent/harness/ReviewModeTest.java',
      'agent/src/test/java/com/vibecode/agent/service/ReviewProcessorTest.java',
      'agent/src/test/java/com/vibecode/agent/service/ReviewContextTest.java',
      'agent/src/test/java/com/vibecode/agent/service/ClaudeProviderTest.java',
    ]) {
      expect([file, exists(file)]).toEqual([file, false]);
    }
    const app = read('agent/src/main/java/com/vibecode/agent/AgentApp.java');
    expect(app).not.toContain('ReviewMode');
    expect(app).not.toContain('ReviewProcessor');
    expect(app).not.toContain('createAiProvider');
  });

  test('FR2 reviewer runtime uses the harness worker as the sole review path', () => {
    const app = read('agent/src/main/java/com/vibecode/agent/AgentApp.java');
    expect(app).toContain('new ReviewWorker(');
    expect(app).not.toContain('shouldRunLegacyReviewer');
    expect(app).not.toContain('shouldRunHarnessReviewer');
    expect(app).not.toContain('legacyShadow');
  });
});
