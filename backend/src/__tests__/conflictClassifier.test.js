const {
  classify,
  isLockfile,
  STATES,
} = require('../services/ConflictClassifier');

describe('ConflictClassifier (fg-36b2)', () => {
  it('treats every known lockfile as regenerable', () => {
    const known = [
      'package-lock.json',
      'npm-shrinkwrap.json',
      'yarn.lock',
      'pnpm-lock.yaml',
      'bun.lockb',
      'Cargo.lock',
      'go.sum',
      'composer.lock',
      'Gemfile.lock',
      'poetry.lock',
      'uv.lock',
      'mix.lock',
      'Podfile.lock',
      'Package.resolved',
      'flake.lock',
      'gradle.lockfile',
      '.terraform.lock.hcl',
    ];

    for (const path of known) {
      expect(isLockfile(path)).toBe(true);
    }
    expect(classify(known).state).toBe(STATES.LOCKFILE);
  });

  it('matches a nested monorepo lockfile by basename', () => {
    const result = classify(['frontend/package-lock.json', 'backend/go.sum']);

    expect(result).toEqual({
      state: STATES.LOCKFILE,
      lockfiles: ['frontend/package-lock.json', 'backend/go.sum'],
      sources: [],
    });
  });

  it('treats a source file as a source conflict even next to lockfiles', () => {
    const result = classify(['package-lock.json', 'src/app.js']);

    expect(result).toEqual({
      state: STATES.SOURCE,
      lockfiles: ['package-lock.json'],
      sources: ['src/app.js'],
    });
  });

  it('does not match a manifest or a lookalike name', () => {
    expect(isLockfile('package.json')).toBe(false);
    expect(isLockfile('package-lock.json.bak')).toBe(false);
    expect(isLockfile('docs/package-lock.json.md')).toBe(false);
    expect(isLockfile('Package.Lock')).toBe(false);
    expect(classify(['package.json', 'go.mod']).state).toBe(STATES.SOURCE);
  });

  it('normalises Windows separators and dedupes', () => {
    const result = classify([
      'frontend\\package-lock.json',
      'frontend/package-lock.json',
      '  src\\app.js  ',
    ]);

    expect(result).toEqual({
      state: STATES.SOURCE,
      lockfiles: ['frontend/package-lock.json'],
      sources: ['src/app.js'],
    });
  });

  it('reports unknown when nothing usable was sent', () => {
    expect(classify([])).toEqual({
      state: STATES.UNKNOWN,
      lockfiles: [],
      sources: [],
    });
    expect(classify([''])).toEqual({
      state: STATES.UNKNOWN,
      lockfiles: [],
      sources: [],
    });
    expect(classify(null).state).toBe(STATES.UNKNOWN);
  });
});
