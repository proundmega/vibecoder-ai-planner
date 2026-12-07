# Three-Worker Flow-Test Plans

**Date:** 2026-11-23
**Status snapshot:** this document records the allocation as of 2026-11-23.
Canonical ticket status remains in each suite's `00` and `PENDING.txt`; re-check
them before starting a wave.

**Purpose:** run three worker runtimes against two real backlogs without
duplicating work or turning every PR into a conflict.

> **Owns:** the operational allocation, verification gates and merge protocol
> for a three-worker fleet.
> **Not here:** ticket status, requirements or design. This document links to
> the suites and indexes instead of copying their status.

Use **one plan per fleet**. Running the planner and GTD plans at the same time
means six workers; the host can size them, but human review and `src/app.js`
conflicts make it a poor first flow test. Recommended order: Plan B first
(ready today), then Plan A once its verification bootstrap exists.

## Naming

- **Plan A** is this repository (`proundmega/vibecoder-ai-planner`). The harness
  code, planning checks and Git-provider work live here.
- **Plan B** is the GTD planner (`proundmega/gtd`).
- The canonical GTD backlog is **proundmega/gtd issues #20–#27** (created
  2026-11-23 from the feature scout).
- `GTD-T5` … `GTD-T12` below are **disposable planner test tickets** in the GTD
  project, created from those issues to exercise the flow. They are not the GTD
  repository's backlog. Recreate them from the issues when resetting the test
  environment.
- The GTD repository's PRs `#5`–`#12` are from the earlier 18-PR build and are
  unrelated to these issue/ticket numbers.
- The only GTD GitHub PR from this pilot is **#19** (archive/restore, issue #20).

---

# Shared fleet shape

Three named supervisor sections, one child each, so logs, worktrees and models
are distinct.

## Plan A — this repository (trusted repo, host mode)

Plan A needs Node, npm, Maven and JDK to install dependencies and run the
backend/frontend/agent tests. `SANDBOX_NETWORK=none` cannot install them, and
setting `HARNESS_VERIFY_COMMANDS` disables the harness's install autodetection.
For the trusted planner repository, use host mode for the first flow test:

```ini
[runtime "planner-flow-a"]
role = worker
model = <planner_credential>/deepseek-v4.1-flash
count = 1
effort = medium
project = <planner_project_id>

[runtime "planner-flow-b"]
role = worker
model = <planner_credential>/deepseek-v4.1-flash
count = 1
effort = medium
project = <planner_project_id>

[runtime "planner-flow-c"]
role = worker
model = <planner_credential>/deepseek-v4.1-flash
count = 1
effort = low
project = <planner_project_id>
```

- `SANDBOX_MODE=host` for the trusted planner repo; do not use host mode for
  untrusted repos.
- Create a **Planner Flow** project connected to
  `https://github.com/proundmega/vibecoder-ai-planner`, with a worker grant and
  its own project-scoped provider credential. Do **not** reuse the GTD
  project/credential.
- Plan A's verification path is a prerequisite, not a copy of the GTD gate.
  Extend the existing `scripts/verify-local.sh` with an `--agent` mode that
  installs missing dependencies, runs only the changed layers, and checks
  changed/new tests. Do not add a second full verification script. Then set
  `HARNESS_VERIFY_COMMANDS='bash scripts/verify-local.sh --agent'`.
- Alternative: Docker with `SANDBOX_NETWORK=allowlist`, an npm/Maven allowlist,
  and the same extended script. This is slower and not needed for the first
  trusted-repo flow test.

## Plan B — GTD (dependency-free, Docker)

```ini
[runtime "gtd-flow-a"]
role = worker
model = gtd-staging/deepseek-v4.1-flash
count = 1
effort = medium
project = 2

[runtime "gtd-flow-b"]
role = worker
model = gtd-staging/deepseek-v4.1-flash
count = 1
effort = medium
project = 2

[runtime "gtd-flow-c"]
role = worker
model = gtd-staging/deepseek-v4.1-flash
count = 1
effort = low
project = 2
```

- `SANDBOX_MODE=docker`, `SANDBOX_REQUIRE=true`, `SANDBOX_NETWORK=none`.
- `gtd-staging` is project-scoped to the GTD project (2). The model alias may be
  shared with Plan A only if the provider credential is global; the project
  cannot be shared.
- GTD has a root `package.json`, a root `test/` directory and no dependencies,
  so `npm test` works without an install.

## Verification gates (per plan, not shared)

**Plan A** — the GTD command is invalid here:

- There is no root `package.json`.
- Tests live in `backend/src/__tests__`, `frontend/src/__tests__` and
  `agent/src/test`.
- A new test file is untracked (the agent does not commit; the supervisor
  stages after verification), so `git diff` misses it. Use
  `git status --porcelain --untracked-files=all -- <paths>` or
  `git ls-files --others --exclude-standard`.
- Explicit `HARNESS_VERIFY_COMMANDS` disables the harness install autodetection,
  and `SANDBOX_NETWORK=none` blocks installs.
- **Prerequisite ticket:** add a `--agent` mode to `scripts/verify-local.sh`.
  It must install missing dependencies, run the changed layers, and fail when
  no changed/new test file exists under `backend/src/__tests__`,
  `frontend/src/__tests__` or `agent/src/test` (use
  `git status --porcelain --untracked-files=all`). Do not start Plan A until it
  exists and passes on a no-op change. Plan B is ready today.

**Plan B** — valid because the repo is dependency-free:

```bash
HARNESS_VERIFY_COMMANDS='npm test; test -n "$(git status --porcelain --untracked-files=all -- test)"'
```

This includes newly added test files. `git diff -- test` alone would not.

## Limits

- 15-minute run cap, 8 files, 400 lines, one ticket per cycle.
- **Plan B:** three workers at 2 CPU / 2 GB sandbox + 768 MB heap fit the
  16 CPU / 31 GB host with headroom.
- **Plan A:** host mode, so there is no per-sandbox reservation; three child
  JVMs plus install/test processes run on the same 16 CPU / 31 GB host.
- Human review is the gate. `fg-31`/`fg-32` (reviewer and fix loop) are being
  built in Plan A lane A; until they land, `request_changes` does not
  automatically start a fixer.

---

# Plan A — This repository's backlog

## Preconditions

1. ~~Merge `#222` (custom templates).~~ Merged as `3868562`.
2. **Operator checkpoint:** run the bt-60 formal staging rerun on merged
   `master` and close/archive bt-60. This is not a worker code ticket and is
   not repeated in a lane.
3. Create the Planner Flow project, worker grant and project-scoped credential.
4. ~~Create and merge `FLOW-0`~~: merged as #226. `scripts/verify-local.sh
   --agent` is the harness gate and was proven on a no-op change.
5. Create the slice tickets below with their `depends_on` edges before starting
   a worker. Do not start a lane on a whole suite.

## Slice catalog

Each row is a **worker ticket**, not a whole suite. `Files` is the planning
estimate; split further if a run would exceed 8 files / 400 lines. `FRs` maps
the slice to the suite's requirements so no requirement is left for a later
worker to discover.

### Prerequisite

| Slice | Work | Files | Depends on |
|---|---|---|---|
| `FLOW-0` | Extend `scripts/verify-local.sh` with `--agent`: install missing deps, run changed layers, detect changed/new tests under all three test trees | 2–3 | — |

`FLOW-0` is a prerequisite ticket, not a suite. It is merged as #226 and proven
on a no-op change; Lane A Wave 1 (`fg-31a`) is unblocked.

### Lane A — review and merge

| Slice | Work | FRs | Files | Depends on |
|---|---|---|---|---|
| `fg-31a` | Review migration + attempt/finding stores + tests | FR7 (attempt/finding schema), FR8 (finding storage) | 5–7 | `FLOW-0` |
| `fg-31b` | Review prompt builder + structured-findings parser + tests | FR2, FR4 | 4–6 | `fg-31a` |
| `fg-31c` | Review harness client + review-ticket processor/OpenCode session + tests | FR1, FR3, FR9 | 6–8 | `fg-31b` |
| `fg-31d` | GitHub review service + phase reconciler + legacy mode + tests | FR5, FR6, FR7 (adoption/re-check), FR8 (request-changes handoff), FR10 | 6–8 | `fg-31c` |
| `fg-32a` | Fix-request schema/migration + `review -> in_progress` state + idempotent request | FR1, FR2 | 6–8 | `fg-31d` |
| `fg-32b1` | Fix queue + atomic claim/lease/renew | FR3, FR4 | 6–8 | `fg-32a` |
| `fg-32b2` | Branch resolution pinned to `reviewed_sha` | FR5 | 4–6 | `fg-32b1` |
| `fg-32c1` | Fix prompt context + fast-forward publish | FR6, FR7 | 6–8 | `fg-32b2` |
| `fg-32c2` | `FIX_LOOP_MODE`/manual dispatch + fixer run + fg-33 fixer-only `startRun` allow path | FR11, FR13 | 6–8 | `fg-32c1` |
| `fg-32d1` | Hand-back to review + round cap/escalation | FR8, FR9 | 5–7 | `fg-32c2` |
| `fg-32d2` | No-progress rule + failure/backoff | FR10, FR12 | 5–7 | `fg-32d1` |
| `fg-36a` | Base-branch resolver + mergeability check | FR1, FR2 | 5–7 | `fg-32d2` |
| `fg-36b` | Update-branch/rebase + conflict classification/hand-off | FR3, FR4 | 6–8 | `fg-36a` |
| `fg-36c` | CI gate + merge queue ordering + configurable merge method | FR5, FR6, FR7 | 6–8 | `fg-36b` |
| `fg-36d` | Post-merge verification + rollback/incident + merge audit | FR8, FR9, FR10 | 6–8 | `fg-36c` |
| `fg-36d1` | Provider-check verification + incident/notification + audit | FR8, FR10 | 6–8 | `fg-36c` |
| `fg-36d2` | Rollback/revert + ticket reopen | FR9 | 4–6 | `fg-36d1` |

`fg-31` has only `00`–`02` today; its slices come from the components in
`planning/fg-31-automatic-review-harness/02_ARCHITECT_DESIGN.md`. `fg-32` and
`fg-36` FR mappings cover every requirement in their `01`; split again if a
slice still exceeds the file cap.

### Lane B — Git provider

| Slice | Work | FRs | Files | Depends on |
|---|---|---|---|---|
| `fg-57a` | Backend `GitProvider` contract + `GitHubService` facade + tests (backend-only) | FR1 | 4–6 | `FLOW-0` |
| `fg-57b` | `project_repos` provider migration/rollback + `GitProjectService` + `HarnessRunService` branch/SHA adoption | FR1, FR6 | 6–8 | `fg-57a` |
| `fg-57c` | Agent `GitService` contract/facade + provider-neutral `HarnessTicketProcessor` publish path | FR1, FR6 | 6–8 | `fg-57b`, `fg-31a` |
| `fg-57d` | Local/bare-SSH provider + credential store/host key + tests | FR5, FR8, FR9 | 6–8 | `fg-57c` |
| `fg-57e` | Forgejo/Gitea connect/push/PR + disposable integration test | FR2, FR3, FR8, FR11 | 6–8 | `fg-57d` |
| `fg-57f` | Generic `/api/v1/git` routes + provider picker/status + docs | FR7, FR10, FR12 | 6–8 | `fg-57e` |
| `fg-57g` | GitLab self-hosted provider + MR test (optional, later) | FR4, FR8 | 6–8 | `fg-57f` |

These are an operational split of `fg-57` Phase 1/2/4; see
`planning/DONE/fg-57-git-provider-abstraction/03_ARCHITECT_IMPLEMENTATION.md`.

### Lane C — repo profiles

| Slice | Work | FRs | Files | Depends on |
|---|---|---|---|---|
| `fg-39a` | FR8/slice 3 flaky-test retry policy + test-data hooks + tests | FR8 | 18–22 (manual; split for worker flow) | `FLOW-0` |
| `fg-39b` | FR3/slice 4a prebuilt per-stack images + pinned toolchains + tests | FR3 | 6–8 | `fg-39a` |
| `fg-39c` | FR4/slice 4b persistent cache quota/watchdog/GC + tests | FR4 | 6–8 | `fg-39b` |
| `fg-39d` | D11 real-Docker/real-repo profile e2e (optional) | D11 | 4–6 | `fg-39c` |
| `fg-39e` | D12 service container disk quota/egress-governed pulls (optional) | D12 | 6–8 | `fg-39c` |

Lane C is `fg-39` only. The required Lane C slices (`fg-39a`-`fg-39c`) are
merged; `fg-39c` landed as #237 (`607ebf1`). `fg-39d`/`fg-39e` are optional and
still open. `fg-48`/`fg-49`/`fg-50` remain blocked by `fg-31`/`fg-47` and are
not part of this flow test.

The manual `fg-39a` landed as 20 files / 692 lines, above the 8-file worker cap.
Before running it through a worker, split it into `fg-39a1` (backend/agent
schema + verifier policy) and `fg-39a2` (harness/profile-validation wiring,
editor and tests), or raise the cap deliberately.

## Waves

| Wave | Lane A | Lane B | Lane C |
|---|---|---|---|
| 1 | `fg-31a` | `fg-57a` | `fg-39a` |
| 2 | `fg-31b` | `fg-57b` | `fg-39b` |
| 3 | `fg-31c` | `fg-57c` (after `fg-31a` merges) | `fg-39c` |
| 4 | `fg-31d` | `fg-57d` | optional `fg-39d` |
| 5 | `fg-32a` | `fg-57e` | optional `fg-39e` |
| 6 | `fg-32b1` | `fg-57f` | — |
| 7 | `fg-32b2` | optional `fg-57g` | — |
| 8 | `fg-32c1` | — | — |
| 9 | `fg-32c2` | — | — |
| 10 | `fg-32d1` | — | — |
| 11 | `fg-32d2` | — | — |
| 12 | `fg-36a` | — | — |
| 13 | `fg-36b` | — | — |
| 14 | `fg-36c` | — | — |
| 15 | `fg-36d` | — | — |

Wave 1 is the flow test: three ticket-sized PRs. Wave 2 proceeds only after the
Wave 1 slice merges in that lane. Set the `depends_on` edges in the Planner Flow
project before each wave; the project does not exist yet and has no tickets.

Lane A is intentionally the long lane. When B or C exhausts, **stop that
worker**; do not let it claim a blocked suite. The optional `fg-39d`/`fg-39e`
and `fg-57g` rows are bounded backfill only after their lane's required slices
merge.

The full dependency map and blocked suites are in `PENDING.txt`; the blocked
set includes `fg-37`, `fg-40`, `fg-46`, `fg-47` and `fg-48`–`fg-52`.

## Dependency note: `fg-31` and `fg-32`

`PENDING.txt` describes a circular guard: `fg-31` references `fg-32` for fix
dispatch, while `fg-32` depends on `fg-31`. Resolve it by scope:

- **Wave 1 ships `fg-31a` only:** review migration, attempt/finding stores and
  tests. Then `fg-31b` (prompt/parser), `fg-31c` (client/processor) and
  `fg-31d` (GitHub review/phase reconciler) follow.
- **`fg-32a` (FR1–2) starts after `fg-31d` merges:** the structured
  request-changes handoff and the `review -> in_progress` state. The queue,
  branch pinning, fixer run, rounds and failure handling are `fg-32b1`–`d2`.
- Update the guard wording when `fg-31d` lands.

## Merge and review protocol

- One PR per worker per run; pause a lane when it has an unreviewed PR.
- Merge order when A and B overlap in agent code: **A (`fg-31a`/`fg-31c`)
  first**, then rebase B and C. `fg-57a` is backend-only in Wave 1 to keep that
  overlap out of the first wave; `fg-57c` may slip a wave if A's agent slice
  lands later.
- Review one PR at a time; run the layer's tests plus the verification in the PR.
- A `request_changes` review has no automated fix loop yet. Fix manually or
  create a branch-bound fixer ticket; do not start the next lane ticket on a
  stale base.
- Stop the fleet after each wave if the PRs touch the same modules; restart
  after merges and rebases.

## Plan A flow metrics

Record per run: ticket/slice, run id, model/effort, duration, files/lines, tests
added, PR, review decision, merge time, rebase/conflict count, re-runs and cost.
The flow test passes when three Wave 1 PRs are open without duplicate claims,
each contains tests, review findings can be routed, and at least one PR merges
without a rebase surprise.

---

# Plan B — GTD feature backlog

## Current state and canonical mapping

- Canonical backlog: **[gtd#20](https://github.com/proundmega/gtd/issues/20) …
  [gtd#27](https://github.com/proundmega/gtd/issues/27)**.
- `GTD-T5` archive/restore: **PR #19 open**, no new tests; triage before Wave 1.
- `GTD-T6` … `GTD-T12`: disposable planner test tickets, not started.
- The GTD repo is dependency-free; the Docker/no-network gate above is valid.

| Canonical issue | Planner test ticket | Feature |
|---|---|---|
| [gtd#20](https://github.com/proundmega/gtd/issues/20) | `GTD-T5` | Archive completed actions and restore them (PR #19 open) |
| [gtd#21](https://github.com/proundmega/gtd/issues/21) | `GTD-T6` | Optional due dates on next actions |
| [gtd#22](https://github.com/proundmega/gtd/issues/22) | `GTD-T7` | Recurring next actions |
| [gtd#23](https://github.com/proundmega/gtd/issues/23) | `GTD-T8` | Subtasks and checklists for actions |
| [gtd#24](https://github.com/proundmega/gtd/issues/24) | `GTD-T9` | Tags for actions and search |
| [gtd#25](https://github.com/proundmega/gtd/issues/25) | `GTD-T10` | Bulk complete, archive and delete actions |
| [gtd#26](https://github.com/proundmega/gtd/issues/26) | `GTD-T11` | Undo for the last destructive planner change |
| [gtd#27](https://github.com/proundmega/gtd/issues/27) | `GTD-T12` | Dark mode toggle |

## Wave 1 — three independent starts

| Ticket | Worker | Scope |
|---|---|---|
| `GTD-T6` due dates | `gtd-flow-a` | `actions.js`, `engage.js`, `app.js` |
| `GTD-T11` undo | `gtd-flow-b` | `store.js`, `app.js` |
| `GTD-T12` dark mode | `gtd-flow-c` | settings/store, `styles.css`, `app.js` |

Set dependencies so the rest stay blocked:

- `GTD-T7` ← `GTD-T6`
- `GTD-T8` ← `GTD-T6`
- `GTD-T9` ← `GTD-T6`
- `GTD-T10` ← `GTD-T5` and `GTD-T6` and `GTD-T11`

These edges are not set in project 2 yet. Set them before Wave 2; until then,
only Wave 1 is claimable.

## Wave 2 — after `GTD-T6` merges

| Ticket | Worker | Depends on |
|---|---|---|
| `GTD-T7` recurring actions | `gtd-flow-a` | `GTD-T6` |
| `GTD-T8` subtasks | `gtd-flow-b` | `GTD-T6` |
| `GTD-T9` tags | `gtd-flow-c` | `GTD-T6` |

## Wave 3

| Ticket | Worker | Depends on |
|---|---|---|
| `GTD-T10` bulk complete/archive/delete | first free | `GTD-T5`, `GTD-T6`, `GTD-T11` |

Merge order: `GTD-T12` → `GTD-T11` → `GTD-T6`, then reboot for Wave 2. Rebase
each PR on `main` before review; run `npm test` again after the rebase. All three
Wave 1 features touch `src/app.js`, so a merge checkpoint is required even
though the claim logic prevents duplicate tickets.

`GTD-T5` / PR #19 is the cautionary example: the existing suite passed while
the feature added no new tests; its acceptance review is still open.

---

# Flow-test exceptions

| Date | Slice | Waived limit | Decision |
|---|---|---|---|
| 2026-11-24 | `fg-57b` | 8 files / 400 lines | Operator accepted one PR after review hardening (provider scoping/config, token scoping, controller authorization, docs). Final diff: 24 files, 1356 additions / 297 deletions. |
| 2026-11-25 | `fg-57e` | 8 files / 400 lines | Operator accepted one PR after review hardening (origin/port/SSH and traversal checks, sub-path clone round-trip, binary/rename/space/tab/octal/bell diff paths, `+++`/`---` path preference, Forgejo `/pulls/` review-number extraction, canonical clone URL, docs). Final diff: 12 files, 957 additions / 12 deletions. |
| 2026-11-26 | `fg-57f` | 8 files / 400 lines | Operator accepted the generic Git route slice (router, controller, validator, mount, route tests, docs); review fixes added strict positive-bigint path ids and the design/E9 alignment. Agent credential/review wiring and the UI picker follow as `fg-57f2`/`fg-57f3`. Final diff: 11 files, 836 additions / 9 deletions. |
| 2026-11-26 | `fg-57f2` | 8 files / 400 lines | Operator accepted one PR for the provider-neutral agent credential (backend token route, agent URL/credential switch, tests/docs); the agent review client follows as `fg-57f2b`. Review fixes kept GitHub PAT on the audited `mintToken` path, authorized granted pool nodes by project grant, scoped the agent token to its provider and restored the self-hosted mode check. Final diff: 14 files, 499 additions / 30 deletions. |
| 2026-11-27 | `fg-57f2b` | 8 files / 400 lines | Operator accepted the file and line overage for one PR on the agent backend-proxied review client: node-authenticated `POST /git/:ticketId/review` with the pushed head/base branch, `BackendReviewClient`, provider wiring, tests and docs. Final diff: 20 files, 467 additions / 30 deletions. |
| 2026-11-27 | `fg-57f3` | 8 files / 400 lines | Operator accepted the overage for one PR on the provider-neutral Git settings UI: generic client/composable, provider-picker view, router/tab wiring, regenerated spec, tests and docs. Most of the diff replaces the two GitHub-only UI files. Final diff: 24 files, 1887 additions / 1002 deletions. |
| 2026-11-27 | `fg-57d2a` | 8 files / 400 lines | Operator accepted the file overage for the D16 token-origin pinning PR (provider base URL plumbing, WorkspaceManager origin checks, harness/profile wiring, tests and docs). Final diff: 12 files, 418 additions / 18 deletions (file and line overage accepted). |
| 2026-11-28 | `fg-57d2b1` | 8 files / 400 lines | Operator accepted the overage for the D13 local-root PR (backend local path root/validation, agent file-root boundary, UI auth-mode fix, unit + real-git integration tests, docs). Final diff: 26 files, 833 additions / 71 deletions. |
| 2026-11-28 | `fg-57d2b` | 8 files / 400 lines | Operator accepted the file overage for the D21 SSH clone/push PR (strict transient GIT_SSH wrapper, deploy-key/known-hosts handling, agent image/compose, tests and docs). Review nits added `ProxyCommand=none`, regular-file/symlink checks, doc qualification and fixed the `openssh-client` GID collision in the image. Final diff: 19 files, 398 additions / 23 deletions. |
| 2026-11-28 | `fg-57g` | 8 files / 400 lines | Operator accepted the file and line overage for the optional GitLab self-hosted merge-request provider (new provider, subgroup/URL parsing, branch/MR/diff/review operations, service MR-number extraction, tests and docs). Review fixes refused API redirects, rejected unusable SSH URLs, required HTTPS, defaulted file refs, quoted diff paths, honored an explicit project id and refreshed the agent count. Final diff: 12 files, 872 additions / 20 deletions. |
| 2026-11-29 | `fg-32d1` | 8 files / 400 lines | Operator accepted the overage for the bounded-rounds/escalation PR (round cap with idempotent retry, shared phase-aware escalation, reviewer/human route, stale-id active-request fallback, request -> ticket lock order, regenerated OpenAPI spec and frontend client, unit + real-Postgres tests and docs). Final diff: 20 files, 1488 additions / 72 deletions. |
| 2026-11-29 | `fg-32d1b` | 8 files / 400 lines | Operator accepted the overage for the FR10 no-progress PR (shared classifier, repeated-critical-findings/no-new-commit escalation, moved-remote/empty-diff/identical-verification escalation, hashed verification/install fingerprints, locked phase and reviewed-SHA re-check, OpenAPI/client regen, unit + real-Postgres tests and docs). Final diff: 20 files, 1413 additions / 70 deletions. |
| 2026-11-29 | `fg-36a` | 8 files / 400 lines | Operator accepted the overage for the base-branch resolver PR (migration + project override, shared resolver, branch/review/credential/profile use, blank-profile inherit for the agent, base-branch client tests, API/spec/client, unit + real-Postgres + agent tests). Final diff: 34 files, 923 additions / 45 deletions. |
| 2026-11-29 | `fg-36a2` | 8 files / 400 lines | Operator accepted the overage for the mergeability PR (provider mergeable/base/head fields, normalizing service, ticket-scoped route, spec/client, unit/provider/route tests). Final diff: 16 files, 655 additions / 10 deletions. |
| 2026-11-29 | `fg-36b1` | 8 files / 400 lines | Operator accepted the overage for the update-branch PR (GitHub provider update, pinned head, structured conflict/retryable results, GitLab fail-closed capability, route, tests, spec/client). Final diff: 19 files, 1045 additions / 9 deletions. |
| 2026-11-30 | `fg-36b2a` | 8 files / 400 lines | Operator accepted the overage for the conflict hand-off PR (classifier, hand-off service, route/validator/controller, tests, spec/client). Final diff: 16 files, 1407 additions / 16 deletions. |
| 2026-11-30 | `fg-36b2b` | 8 files / 400 lines | Operator accepted the overage for the fixer conflict-resolution PR (merge/abort helpers, processor hooks, prompt section, base resolution, real-git and processor tests). The `7809794` review found four blocking gaps in the normal conflict path (index-only marker check, single-parent commit, base-sized guard diff, install on a conflicted tree); the fixes add real marker scans, a two-parent merge commit, a base-head guard base, the install skip and merge-state cleanup. Review-fix increment: 10 files, 657 additions / 78 deletions; cumulative PR: 11 files, 987 additions / 45 deletions. The review-fix overage is accepted under this row. |
| 2026-12-01 | `fg-36c1` | 8 files / 400 lines | Operator accepted the overage for the merge gate (MergeService approval/audit/checks, provider checks/merge, routes, tests, spec/client). Final diff: 23 files, 2183 additions / 26 deletions. |
| 2026-12-01 | `fg-36c` | 8 files / 400 lines | Operator accepted the overage for the DB merge queue layered on fg-36c1 (migration + project policy, queue service, provider check/merge additions, queue routes, spec/client, unit + real-Postgres tests, docs). Final diff: 35 files, 3174 additions / 96 deletions (file and line overage accepted). |
| 2026-12-02 | `fg-36d1` | 8 files / 400 lines | Operator accepted the overage for post-merge verification (migration + project policy, verifier service/incidents/notifications, provider commit checks, queue hook/sweep, routes, spec/client, unit + real-Postgres tests, docs). Final diff: 45 files, 3503 additions / 45 deletions (file and line overage accepted). |
| 2026-12-02 | `fg-36d2` | 8 files / 400 lines | Operator accepted the overage for merge rollback (migration + incident columns, rollback service/claim, GitHub GraphQL revert, GitLab revert branch/MR, reopen, notification/audit, route, spec/client, unit + real-Postgres tests, docs). Final diff: 35 files, 1930 additions / 19 deletions (file and line overage accepted). |
| 2026-12-02 | `fg-67` | 8 files / 400 lines | Operator accepted the overage for the revert-confirmation reconciler (review-by-number service, incident reconcile/complete/reopen, sweep wiring, unit + real-Postgres tests, new lightweight suite and indexes; renumbered from fg-64 in the closeout). Final diff: 12 files, 736 additions / 4 deletions (file and line overage accepted). |
| 2026-12-02 | `fg-68` | 8 files / 400 lines | Operator accepted the overage for the expired-merge reconciler (provider-confirmed stale re-claim, ticket finalization, request/process/sweep wiring, unit + real-Postgres tests including concurrent reconcilers, new lightweight suite and indexes). Final diff: 10 files, 694 additions / 38 deletions (file and line overage accepted). |
| 2026-12-02 | `fg-69` | 8 files / 400 lines | Operator accepted the file overage for the bounded verification sweep (multi-batch drain, config plumbing, unit tests, new lightweight suite and indexes). Final diff: 11 files, 258 additions / 23 deletions. |
| 2026-12-02 | `fg-73` | 8 files / 400 lines | Operator accepted the file overage for the opt-in merge-queue worker (due-project selection, one-pass worker, interval config/Compose, unit + real-Postgres tests, new lightweight suite and indexes). Final diff: 12 files, 439 additions / 1 deletion. |
| 2026-12-03 | `fg-77` | 8 files / 400 lines | Operator accepted the file and line overage for the gated, atomic merge-queue supersede (ticket-locked phase/approved-head preflight, transactional cancel + insert, `superseded` through the service/controller/OpenAPI/client, unit + real-Postgres + route tests including an unapproved-head regression and insert-failure rollback, new lightweight suite). Final diff: 14 files, 825 additions / 34 deletions; code/config is 9 files (file and line overage accepted). |
| 2026-12-03 | `fg-82` | 8 files / 400 lines | Operator accepted the file and line overage for bounded merge-queue retry/backoff (migration 076 with attempt/next-attempt columns and a due index, claim/due filters, `markRetry` with exponential backoff and a cap, worker summary, config/Compose, unit + real-Postgres/migration tests, full planning suite). Final diff: 17 files, 693 additions / 11 deletions (file and line overage accepted). |
| 2026-12-03 | `fg-85` | 8 files / 400 lines | Operator accepted the file overage for the bounded branch-update poll (service poll loop with injected sleep, config/Compose/route docs, unit tests and a lightweight suite). Final diff: 13 files, 387 additions / 16 deletions (file overage accepted). |
| 2026-12-05 | `fg-94` | 8 files / 400 lines | Operator accepted the file overage for the merge-queue audit correlation (service/queue/verification pass-through, unit + real-Postgres audit coverage, new lightweight suite and deferred-register updates). Final diff: 15 files, 282 additions / 2 deletions; service/test changes are 8 files. |
| 2026-12-05 | `fg-102` | 8 files / 400 lines | Operator accepted the file and line overage for the merge/rollback/verification outcome metrics (metrics definitions and allowlists, merge/queue/rollback/verification call sites, five test files, a lightweight suite and index/register updates). Final diff: 16 files, 585 additions / 16 deletions. |
| 2026-12-06 | `fg-109` | 8 files / 400 lines | Operator accepted the file and line overage for deterministic npm lockfile regeneration (new `package-lock.json` regenerator and security regression tests, `FixWorker` ordering/failure wiring, workspace conflict getter, lightweight suite and index updates). Final diff: 12 files, 633 additions / 5 deletions. |
| 2026-12-06 | `fg-114` | 8 files / 400 lines | Operator accepted the file and line overage for post-merge deploy-preview verification (migration 077, project setting model/service/controller/validator, GitHub Deployments provider/read, verifier gate, targeted tests and suite/index updates). Final diff: 23 files, 741 additions / 46 deletions. |
| 2026-12-06 | `fg-115` | 8 files / 400 lines | Operator accepted the file and line overage for the post-merge smoke command (migration 078 and queue, project setting, verifier state, agent claim/run/report processor, backend/agent tests and suite/index updates). Review round 1 added contract, route, controller, deadline and host-mode tests. Review round 2 added the moved-base clone and null-base guard. Final diff: 33 files, 2116 additions / 47 deletions. |
| 2026-11-28 | `fg-32d2b` | 8 files / 400 lines | Operator accepted the overage for the fix failure slice (backend requeue/backoff/escalation service and route, the agent's pending-failure retries, the expired-lease queue listing, live-lease and left-`in_progress` guards, Compose forwarding, tests and docs). Review fixes added the expired-row listing, the live-lease refusal, the termination path and the failure-supersede test. Final diff: 16 files, 955 additions / 18 deletions. |

The limits below still apply to later slices; this row is a one-off operator
waiver, not a new default.

# Flow-test stop conditions

Pause the fleet and fix the flow when any of these happens:

- verification fails twice for the same ticket;
- no changed/new test file in a code PR;
- the diff exceeds 8 files or 400 lines;
- a worker starts a ticket whose dependency is not `done`;
- two workers claim the same ticket or a duplicate PR appears;
- a lane has more than one PR awaiting review;
- the reviewer requests changes and the next ticket starts on the stale base;
- the run exceeds the 15-minute or budget cap.

# Open decisions

1. Run Plan B first (ready today) and Plan A after the `scripts/verify-local.sh
   --agent` mode exists, or bootstrap Plan A immediately.
2. Confirm Plan A host mode for the trusted planner repo versus Docker with an
   npm/Maven allowlist.
3. Confirm the Plan A lane C scope: `fg-39` slice 3 first. bt-60 is an operator
   checkpoint, not a worker ticket.
4. Confirm the `fg-31`/`fg-32` guard correction so Phase 1 is not blocked by
   its own fix-dispatch dependency.
5. GitHub App vs PAT for later waves; the current staging uses PAT local mode
   and a disposable provider key.
