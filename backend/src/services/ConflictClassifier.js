/**
 * fg-36b2 (FR4, first slice): classify a merge conflict by file.
 *
 * A conflict that only touches dependency lockfiles can be regenerated from
 * the manifest instead of spending a fix round: the lockfile is derived data
 * and both sides are usually correct for their own dependency sets. Anything
 * else is a source conflict and needs a fixer that sees both sides.
 *
 * The list is deliberately explicit. A tool lockfile that is missing here is
 * a source conflict, which is the safe direction: it costs a fix round, it
 * never silently regenerates a file nobody asked us to rewrite.
 */

const LOCKFILES = new Set([
  // JavaScript / TypeScript
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'deno.lock',
  // Rust / Go
  'Cargo.lock',
  'go.sum',
  // PHP / Ruby
  'composer.lock',
  'Gemfile.lock',
  // Python
  'poetry.lock',
  'Pipfile.lock',
  'uv.lock',
  'pdm.lock',
  // Elixir / Dart
  'mix.lock',
  'pubspec.lock',
  // Swift / .NET
  'Podfile.lock',
  'Package.resolved',
  'packages.lock.json',
  // Nix / Gradle / Haskell / Terraform
  'flake.lock',
  'gradle.lockfile',
  'cabal.project.freeze',
  'stack.yaml.lock',
  '.terraform.lock.hcl',
]);

const STATES = Object.freeze({
  LOCKFILE: 'lockfile',
  SOURCE: 'source',
  UNKNOWN: 'unknown',
});

function normalizePath(value) {
  return String(value == null ? '' : value).replace(/\\/g, '/');
}

function basename(path) {
  const normalized = normalizePath(path).replace(/\/+$/, '');
  const index = normalized.lastIndexOf('/');
  return index === -1 ? normalized : normalized.slice(index + 1);
}

/** True when the path names a dependency lockfile we can regenerate. */
function isLockfile(path) {
  return LOCKFILES.has(basename(path));
}

/**
 * Classify the reported conflicting paths.
 *
 * - no usable path: `unknown` (the caller falls back to a human);
 * - only lockfiles: `lockfile` (regenerate, no fix round);
 * - any other path: `source` (hand off to a fixer).
 */
function classify(paths) {
  const seen = new Set();
  const lockfiles = [];
  const sources = [];
  for (const raw of Array.isArray(paths) ? paths : []) {
    const path = normalizePath(raw).trim();
    if (!path || seen.has(path)) continue;
    seen.add(path);
    if (isLockfile(path)) lockfiles.push(path);
    else sources.push(path);
  }
  let state = STATES.UNKNOWN;
  if (lockfiles.length > 0 && sources.length === 0) state = STATES.LOCKFILE;
  else if (sources.length > 0) state = STATES.SOURCE;
  return { state, lockfiles, sources };
}

module.exports = {
  LOCKFILES,
  STATES,
  isLockfile,
  classify,
  basename,
};
