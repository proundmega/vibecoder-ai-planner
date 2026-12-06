const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SCRIPT = path.join(__dirname, '../../../scripts/check-generated-api.sh');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'generated-api-'));
  fs.mkdirSync(path.join(dir, 'backend'));
  fs.mkdirSync(path.join(dir, 'frontend'));
  fs.mkdirSync(path.join(dir, 'artifacts'));
  fs.writeFileSync(path.join(dir, 'artifacts/spec.json'), '{}\n');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.test'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'test'], { cwd: dir });
  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir });
  return dir;
}

function run(dir, overrides = {}) {
  const result = spawnSync('bash', [SCRIPT], {
    cwd: dir,
    env: {
      ...process.env,
      CHECK_GENERATED_ROOT: dir,
      CHECK_GENERATED_SPEC_CMD: 'true',
      CHECK_GENERATED_API_CMD: 'true',
      CHECK_GENERATED_PATHS: 'artifacts',
      ...overrides,
    },
    encoding: 'utf8',
  });
  return { ...result, output: `${result.stdout}${result.stderr}` };
}

describe('generated API artifact check (fg-98)', () => {
  const dirs = [];
  const make = () => {
    const dir = fixture();
    dirs.push(dir);
    return dir;
  };

  afterEach(() => {
    while (dirs.length) {
      fs.rmSync(dirs.pop(), { recursive: true, force: true });
    }
  });

  test('FR1: passes when regeneration leaves the artifacts clean', () => {
    const result = run(make());

    expect(result.status).toBe(0);
    expect(result.output).toContain('up to date');
  });

  test('FR1: fails when a tracked artifact changes', () => {
    const result = run(make(), {
      CHECK_GENERATED_SPEC_CMD: 'echo changed > ../artifacts/spec.json',
    });

    expect(result.status).toBe(1);
    expect(result.output).toContain('generated API artifacts are stale');
    expect(result.output).toContain('artifacts/spec.json');
  });

  test('FR1: fails when regeneration adds an untracked artifact', () => {
    const result = run(make(), {
      CHECK_GENERATED_API_CMD: 'touch ../artifacts/new-model.ts',
    });

    expect(result.status).toBe(1);
    expect(result.output).toContain('new-model.ts');
  });

  test('FR2: both local and CI entry points run the check', () => {
    const root = path.join(__dirname, '../../..');
    const verify = fs.readFileSync(path.join(root, 'scripts/verify-local.sh'), 'utf8');
    const jenkins = fs.readFileSync(path.join(root, 'Jenkinsfile'), 'utf8');
    const backendPkg = JSON.parse(
      fs.readFileSync(path.join(root, 'backend/package.json'), 'utf8')
    );
    const frontendPkg = JSON.parse(
      fs.readFileSync(path.join(root, 'frontend/package.json'), 'utf8')
    );

    expect(verify).toContain('bash scripts/check-generated-api.sh');
    expect(jenkins).toContain("stage('Generated API')");
    expect(jenkins).toContain('bash scripts/check-generated-api.sh');
    expect(backendPkg.scripts['generate:spec']).toBeDefined();
    expect(frontendPkg.scripts['generate:api']).toBeDefined();
  });

  test('FR1: detects untracked artifacts even when git status hides them', () => {
    const dir = make();
    const cfg = path.join(dir, 'gitconfig');
    fs.writeFileSync(cfg, '[status]\n\tshowUntrackedFiles = no\n');

    const result = run(dir, {
      CHECK_GENERATED_API_CMD: 'touch ../artifacts/new-model.ts',
      GIT_CONFIG_GLOBAL: cfg,
    });

    expect(result.status).toBe(1);
    expect(result.output).toContain('new-model.ts');
  });

  test('NFR1: rejects an empty path override', () => {
    const result = run(make(), { CHECK_GENERATED_PATHS: ' ' });

    expect(result.status).toBe(2);
    expect(result.output).toContain('CHECK_GENERATED_PATHS is empty');
  });

  test('NFR1: only the configured paths are inspected', () => {
    const dir = make();
    fs.writeFileSync(path.join(dir, 'backend/unrelated.txt'), 'noise\n');

    const result = run(dir);

    expect(result.status).toBe(0);
  });
});
