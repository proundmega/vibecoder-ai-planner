const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../../..');
const REF_RE = /\$\{([A-Z_][A-Z0-9_]*)/g;

function read(relative) {
  return fs.readFileSync(path.join(ROOT, relative), 'utf8');
}

function composeReferences(files) {
  const vars = new Set();
  for (const file of files) {
    const text = read(file);
    for (const match of text.matchAll(REF_RE)) {
      vars.add(match[1]);
    }
  }
  return vars;
}

function documentedKeysFromText(text) {
  const active = new Set();
  const commented = new Set();
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    const activeMatch = trimmed.match(/^([A-Z_][A-Z0-9_]*)\s*=/);
    if (activeMatch) {
      active.add(activeMatch[1]);
      continue;
    }
    const commentedMatch = trimmed.match(/^#\s*([A-Z_][A-Z0-9_]*)\s*=/);
    if (commentedMatch) commented.add(commentedMatch[1]);
  }
  return { active, commented };
}

function documentedKeys(file) {
  return documentedKeysFromText(read(file));
}

describe('Compose environment example parity', () => {
  test('server .env.example documents every variable referenced by server Compose files', () => {
    const composeFiles = [
      'docker-compose.yml',
      'docker-compose.override.yml',
      'docker-compose.test.yml',
      'docker-compose.e2e.yml',
    ];
    const referenced = composeReferences(composeFiles);
    const { active, commented } = documentedKeys('.env.example');
    const documented = new Set([...active, ...commented]);
    const missing = [...referenced].filter((key) => !documented.has(key)).sort();
    expect(missing).toEqual([]);
  });

  test('agent .env.example documents every variable referenced by agent Compose files', () => {
    const composeFiles = [
      'agent/docker-compose.yml',
      'agent/docker-compose.sandbox.yml',
      'agent/docker-compose.remote.yml.example',
    ];
    const referenced = composeReferences(composeFiles);
    const { active, commented } = documentedKeys('agent/.env.example');
    const documented = new Set([...active, ...commented]);
    const missing = [...referenced].filter((key) => !documented.has(key)).sort();
    expect(missing).toEqual([]);
  });

  test('generated deployment package env examples keep the same coverage', () => {
    const { buildFiles } = require('../../../scripts/build-deploy-package');
    const digest = `sha256:${'a'.repeat(64)}`;
    const image = (name) => `192.168.3.51:3300/gitadmin/${name}@${digest}`;
    const { files } = buildFiles({
      RELEASE_TAG: 'parity-test',
      REGISTRY_URL: '192.168.3.51:3300',
      VIBECODE_BACKEND_IMAGE: image('vibecode-backend'),
      VIBECODE_FRONTEND_IMAGE: image('vibecode-frontend'),
      AGENT_IMAGE: image('vibecode-agent'),
      SANDBOX_IMAGE: image('vibecode-agent-sandbox'),
      SANDBOX_PROXY_IMAGE: image('vibecode-sandbox-proxy'),
      POOL_AGENT_IMAGE: image('vibecode-agent'),
    });
    const serverRefs = composeReferences([
      'docker-compose.yml',
      'docker-compose.override.yml',
      'docker-compose.test.yml',
      'docker-compose.e2e.yml',
    ]);
    const agentRefs = composeReferences([
      'agent/docker-compose.yml',
      'agent/docker-compose.sandbox.yml',
      'agent/docker-compose.remote.yml.example',
    ]);
    const serverDocs = documentedKeysFromText(
      files.get('server/.env.example').content.toString('utf8')
    );
    const agentDocs = documentedKeysFromText(
      files.get('agent/.env.example').content.toString('utf8')
    );
    const serverDocumented = new Set([...serverDocs.active, ...serverDocs.commented]);
    const agentDocumented = new Set([...agentDocs.active, ...agentDocs.commented]);
    expect([...serverRefs].filter((key) => !serverDocumented.has(key)).sort()).toEqual([]);
    expect([...agentRefs].filter((key) => !agentDocumented.has(key)).sort()).toEqual([]);
  });

  test('documented active example defaults do not enable unsafe shared modes', () => {
    const server = documentedKeys('.env.example');
    const agent = documentedKeys('agent/.env.example');
    expect(server.active.has('GITHUB_AUTH_MODE')).toBe(true);
    expect(server.active.has('ALLOW_PAT')).toBe(true);
    expect(agent.active.has('GITHUB_AUTH_MODE')).toBe(true);
    expect(agent.active.has('ALLOW_PAT')).toBe(true);
    expect(server.active.has('ALLOW_INSECURE_AGENT_ENROLLMENT')).toBe(false);
    expect(agent.active.has('ALLOW_INSECURE_AGENT_ENROLLMENT')).toBe(false);
  });
});
