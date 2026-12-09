---
id: "fg-124"
title: "Profile-Aware Smoke Sandbox"
status: done
priority: "P3"
effort: "Small"
scope: "Agent"
template: light
risk: "medium"
created: "2026-12-08"
updated: "2026-12-09"
pr: 481
branch: "feat/fg-124-smoke-profile"
depends_on: ["fg-115", "fg-39"]
---

# 00 — Profile-Aware Smoke Sandbox (fg-124)

> **Light suite (default for a small single-layer ticket).** Owns status,
> requirements, assumptions, change impact, gates, deferred scope and decisions.

## Why this ticket exists

fg-115 runs the post-merge smoke command in the default sandbox, so a project
that relies on its fg-39 repo-profile image, environment or dependency caches
may fail the smoke for reasons unrelated to the merge. fg-115 D3 asks the smoke
processor to apply the active profile to its sandbox.

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | A claimed smoke job fetches the active repo profile before the command deadline and applies its image, environment, caches and services through `SandboxConfig.withRepoProfile`; a missing profile keeps the existing default sandbox. | Processor test with a profile source verifies `withRepoProfile(profile, projectId, version, repoDir, cacheDir)` and that the profile sandbox spec is created. |
| FR2 | An invalid profile fails the job with `invalid repo profile: ...` before clone; a profile whose `repo_url` points at a different repository fails before clone; a profile requiring mTLS fails closed with a clear error; a transient fetch failure or a missing profile keeps the default sandbox. | Processor tests cover the invalid, mismatched and mTLS paths (no clone or sandbox) and the transient/missing paths that still run the command and pass. |
| NFR1 | No schema, route or API-contract change; the command still runs in the Docker sandbox with one clone + command deadline, never publishes, and host mode stays refused. | Existing smoke, sandbox and host-mode tests pass; no generated API diff. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | The profile fetch is quick enough to run before the deadline starts and must not consume the command budget. | A slow backend could shorten the command window. | The fetch happens before `deadlineNanos` is computed; a failure falls back without failing the job. |
| A2 | `withRepoProfile` already merges image/env/caches/services and rejects profile services in host mode. | The sandbox would miss a profile setting. | The processor calls the same helper as build/validation runs; the test asserts the call and the returned spec. |
| A3 | The smoke command is self-contained; profile setup is not run before it. | A Node/Python command may need a dependency install. | Documented as deferred D1; projects can include the install in the smoke command. |
| A4 | Profile mTLS is not wired into the smoke path in this slice. | A profile that requires client certificates would fail closed. | FR2 refuses the job with a clear mTLS error; support is deferred D2. |

## Change impact

`MergeSmokeProcessor` gains a `RepoProfileSource` (defaulting to the existing
`RepoProfileFetcher`), fetches the active profile before the deadline and uses
the resulting `SandboxConfig` for the sandbox. Before applying it, the profile's
`repo_url` is compared with the configured clone URL using the same
normalization as the build and fix paths, so a stale profile cannot be applied
to a reconnected repository. The backend job/queue, command timeout, reporting,
host-mode refusal and no-publish behavior are unchanged. Tests add a fake source
for the profile, mismatch, invalid, mTLS, transient-failure and missing-profile
paths.

Failure modes and security:

- An invalid profile fails the job before clone instead of running project code
  with a partially applied environment.
- A profile bound to a different repository fails before clone, so a project
  reconnected after the profile was activated cannot run with the old profile's
  image/env/caches.
- An mTLS-requiring profile fails closed rather than running without
  certificates.
- A transient profile fetch failure keeps the default sandbox and logs; the
  command still runs under the same Docker/egress/secretless boundary.
- The profile image/env/cache values are the same validated values used by the
  build path; the smoke command still never publishes.

## Readiness gate (before implementation)

- [x] Scope is one layer and the root cause is understood.
- [x] Every requirement has a testable acceptance statement.
- [x] Assumptions are listed with a validation path.
- [x] The verification command/test is identified.
- [x] No database schema, migration or API-contract change is involved.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan + implementation | PR #481; feature `852ca518`, review fix `f6f5fecb`; master merge `b4331c98`; merge head `d90e999f` | ☑ |
| Verification results | `03` → Results (agent 1364, 10 skipped; targeted 18; backend 2978; lint 0 errors); Jenkins PR-481 #5 (`400bda84`) SUCCESS; merged as `d90e999f` | ☑ |
| Merge | #481 merged `d90e999f`; `fg-115` D3 closed; fg-124 D1/D2/D3 remain deferred | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Run the profile setup before the smoke command | self | Agent | follow-up; the command is currently self-contained | open |
| D2 | Apply profile mTLS material to the smoke sandbox | self | Security | follow-up; the build path already fetches it | open |
| D3 | Surface the effective smoke sandbox/profile in the UI | self | UX | follow-up; no smoke settings surface yet | open |

## Decisions needed from the user

*None; the smoke command keeps its existing command/timeout semantics, and the
profile only supplies the sandbox image/env/caches/services.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` Results has a dated, non-placeholder row.
- [x] Tests carry the requirement ID; no non-waived `missing`/`partial` gap.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
