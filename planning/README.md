# Planning Suites

One folder per ticket: `planning/<id>-<slug>/`. A suite is a small set of
documents with **one owner per fact** — no fact is copied into a second file.

## Document set

| File | Required | Owns (the only place this lives) |
|---|---|---|
| `00_ARCHITECT_CHECKLIST.md` | yes | status, dates, PR/branch, **status evidence**, readiness gate, **deferred register**, user decisions; for a light suite, also requirements, assumptions and change impact |
| `01_ARCHITECT_REQUIREMENT.md` | full only | problem, goals/non-goals, numbered `FR*`/`NFR*`, assumptions, change impact |
| `02_ARCHITECT_DESIGN.md` | full only | current-state audit, design, data model, contracts, failure modes, security, review focus, rollout |
| `03_ARCHITECT_IMPLEMENTATION.md` | yes | work order, per-file changes, **verification matrix**, review record, results |
| `04_SPECIFICATION.md` | optional | execution-time only: exact file operations for an implementation agent; after execution the code and tests are authoritative, not this spec |
| `05_RUNBOOK.md` | optional | operational procedures (health, recover, dead-letter, rollback) |

`ENGINEERING_STANDARDS.md` holds the repo-wide rules (paths, commands, test
layers, coverage, API conventions) and the canonical planning gates. Templates
link to it instead of restating it.

A light suite is the **default** for a small, single-layer ticket. Use the full
`00`–`03` when the change is `high` risk (see
`ENGINEERING_STANDARDS.md#planning-gates`) or spans layers. Copy
`planning/lightweight/00` and `planning/lightweight/03`; requirements,
assumptions and change impact live in the lightweight `00`, and `01`/`02` are
intentionally omitted. New suites record `template: light|full` and
`risk: low|medium|high` in `00`.

## The rules

1. **One fact, one home.** The table above is binding. If another doc needs the
   fact, it links to the owner — it does not restate or paste the table.
2. **Requirements are numbered.** Every requirement is `FR1`, `FR2`, …, and
   every non-functional/safety requirement is `NFR1`, …. Acceptance criteria
   and tests reference those IDs. This is what makes conformance checkable.
3. **Deferred work is recorded once** in `00` → *Deferred register*. `01`'s
   out-of-scope section may summarise, but never duplicates the table. `02`
   and `04` do not carry a copy at all.
4. **Status lives in `00` frontmatter.** No other file carries a `Status:`
   line. Do not hand-edit "slice N implemented" prose; it goes stale.
5. **`04` refines, never repeats.** It contains exact file operations and test
   cases; it does not restate the requirement, the design, or acceptance.
6. **No placeholder sections kept "for completeness".** Delete a section that
   does not apply rather than leaving `[TBD]`.
7. **Shared-model changes reconcile their dependents.** A suite that changes a
   shared contract (identity, schema, roles, deployment shape, provider
   config) must list the affected suites in `01` → *Change impact* and either
   update their **planned** docs in the same PR or add a `Relationship to
   <id>` note to their `00` explaining what is superseded and what stays.
   Merged/done suites get a note, never a rewrite of their history.

## Review policy

Every planning or implementation change goes through the same layered gate.
The layers are independent: a change can pass one and fail another.

| Layer | Owner | What it checks | Gate |
|---|---|---|---|
| 0. Deterministic | CI / `check-planning.js` + `check-templates.js` | structure, template caps, status, matrix coverage, results, tests, lint, paths | blocking |
| 1. Author self-check | author | ticket checks, `03` review record/results, evidence | blocking |
| 2. Pre-implementation risk review | `fg-45` (merged; `planning/DONE/fg-45-ticket-quality-gates/`) | assumptions/change impact present; full medium/high suites also carry failure modes and security | blocking; readiness gate available (`READINESS_GATE_MODE=off\|warn\|enforce`, default `warn`, `enforce` opt-in) |
| 3. Independent reviewer | reviewer agent (`fg-31`) | requirements/design/code against evidence | blocking findings |
| 4. Second reviewer | `fg-47` (planned) | different model/provider/context; adversarial pass | blocking findings |
| 5. Fixer | separate fixer (`fg-32`) | resolve blocking findings, hand back the new SHA | bounded rounds |
| 6. Traceability | `fg-51` (merged; `planning/DONE/fg-51-requirement-traceability/`) | every `FR*`/`NFR*` maps to code, a test and passing verification at the reviewed SHA; gap report | blocking; gate available (`TRACEABILITY_GATE_MODE=off\|warn\|enforce`, default `warn`, `enforce` opt-in) |
| 7. Human | human | final approval, security, architecture, product intent | blocking |

Layer 2 is implemented by `fg-45` (merged); the readiness gate is available with
`READINESS_GATE_MODE=warn` by default and `enforce` opt-in. Layer 6 is
implemented by `fg-51` (merged): the trace gate runs before
`review -> human_approval` with `TRACEABILITY_GATE_MODE=warn` by default and
`enforce` opt-in. The deterministic checks in `check-planning.js` and
`check-templates.js` cover layers 0–1 only.

Rules:

- **Reviewer ≠ author.** A reviewer is a separate session/agent, read-only,
  with no access to the author's chain-of-thought. See `fg-31`.
- **Evidence, not assertion.** Every finding needs a file:line, a failing
  command/test, or a cited rule. Findings without evidence are non-blocking.
- **Only blocking findings gate.** Classify severity; do not ping-pong on
  non-blocking nits. Record the resolution in `03`.
- **Bounded loop.** `fg-32` allows two fix rounds after round 0. Escalate on
  no progress, repeated findings, a moved remote head, or a disagreement about
  intent.
- **No self-approval.** Reviewer and fixer cannot merge or approve; the human
  gate decides.
- **Model diversity is a decorrelator.** A same-model review in a fresh
  context is useful; the second pass (`fg-47`) should use a different model
  family/provider where available.
- **Claims must match state.** If a document says "implemented", "merged",
  "done", or "N open follow-ups", it must cite the evidence. A planning PR is
  **plan merged**, never `done`. The index labels in `PENDING.txt` and
  `HARNESS_ROADMAP.md` must match `00`.
- **Risk before code.** No ticket starts implementation until its assumptions,
  change impact and (for non-small work) failure modes and security
  considerations are present and approved. This is a readiness check, not a
  new phase. (`fg-45` merged; `READINESS_GATE_MODE=warn` by default, `enforce`
  opt-in.)
- **Traceability before merge.** In `enforce`, no ticket reaches
  `human_approval` or merge with an unresolved non-waived `missing`/`partial`
  requirement unless a scoped, reason-bearing, expiring waiver is recorded.
  The merge path re-reads the snapshot at the approved head and rejects a
  stale snapshot; a missing snapshot is grandfathered. Code coverage is not
  requirement coverage. (`fg-51` merged; `TRACEABILITY_GATE_MODE=warn` default,
  `enforce` opt-in.)
- **AI drafts, humans ratify.** An agent may draft risk sections or propose
  mappings, but it cannot mark an assumption validated, waive a gap or approve
  the plan.

### Pre-implementation risk review (`fg-45`)

Before plan approval and pickup:

- Full suite: `01` carries an **Assumptions** table (assumption, impact if
  wrong, validation/evidence) and a **Change impact** table (API, DB, frontend,
  agent, permissions, jobs, downstream, rollback). `02` carries **Failure modes
  and recovery** and **Security considerations** for medium/high risk.
- Light suite: `00` carries the assumptions and change-impact sections; there is
  no `02`. A high-risk change escalates to the full template.
- Canonical risk classes and gates: `ENGINEERING_STANDARDS.md#planning-gates`.
- The deterministic check verifies that the sections exist, are non-empty and
  contain no placeholders. The independent reviewer and the human decide
  whether each row is real and testable.
- A small fix follows the reduced path: a one-line assumptions statement and
  change impact may be `n/a` with a reason; no failure-mode/security tables
  unless the fix touches auth, permissions, migrations, the agent boundary,
  external calls or secrets.

### Requirement traceability (`fg-51`)

Before `review -> human_approval` and before merge:

- Every `FR*`/`NFR*` must map to code, at least one test and passing
  verification evidence at the reviewed SHA.
- The report is per-requirement rows plus counts (`verified`, `partial`,
  `missing`, `waived`), not a composite percentage.
- A suite-level green run without a mapped test is `partial`, not `verified`.
- Missing/partial requirements block in `enforce`; waivers name specific
  requirement IDs and carry a reason, expiry, permission and audit row.
  `POST /tickets/:id/traceability/waive` requires `TICKET_TRACEABILITY_WAIVE`
  plus project membership and refuses an agent caller.
- The gate runs on `review -> human_approval`. `TRACEABILITY_GATE_MODE`
  (`off|warn|enforce`, default `warn`) records `gate_blocked` and allows in
  `warn`, and rejects the transition in `enforce` when non-waived
  `missing`/`partial` rows exist or the snapshot SHA is not the reviewed SHA.
  A ticket without a snapshot is grandfathered; `enforce` fails closed when the
  trace store is unavailable.
- Recompute (`POST /tickets/:id/traceability/recompute`) uses the agent
  `X-API-Key` evidence path. A human JWT is a break-glass path and is rejected
  unless `TRACEABILITY_ALLOW_HUMAN_RECOMPUTE=true`; the event records
  `actor_type` from the credential, so an agent key stays `agent`.

### Claim verification

`00` carries a short **Status evidence** table (claim → evidence). Keep it
factual and machine-checkable; do not use prose that the checker cannot
resolve. Existing `planned` suites may add it when they move to
`in_progress`; a `done` suite must have it. `planning/check-planning.js`
verifies the structural claims now. The future `fg-48` `check-claims` script
will verify the evidence table, index labels, matrix coverage and results
without trying to interpret design prose.

## Status vocabulary

| `00` status | Meaning | Index label |
|---|---|---|
| `planned` | docs complete, not implemented | `Planned` or `Plan merged (#N); implementation pending` |
| `in_progress` | implementation started | `In progress` |
| `in_review` | implementation PR open | `In review (#N)` |
| `done` | implementation merged | `Merged (#N)` |
| `deferred` | deliberately not scheduled | `Deferred` |

`done` requires the implementation PR/commit, a dated `03` Results row and
verification evidence. A merged planning PR leaves the suite `planned`.

## Lifecycle

```
planned → in_progress → in_review → done
                    ↘ deferred / cancelled
```

- `planned` — docs complete, not started.
- `in_progress` — implementation started; update `updated` when state moves.
- `in_review` — PR open.
- `done` — merged; move the folder to `planning/DONE/`.
- `deferred` — deliberately not scheduled; keep the reason in the register.

## Creating a suite

1. Choose the template from the risk class in
   `ENGINEERING_STANDARDS.md#planning-gates`. Default: copy
   `planning/lightweight/00` and `03` for a small single-layer ticket. Use the
   full `00`–`03` for `high` risk or a multi-layer change; add `04` only when an
   implementation agent needs exact file operations.
2. Fill `00` first: id, title, `template`, `risk`, status, dependencies, status
   evidence. For a light suite, also fill requirements, assumptions and change
   impact in `00`.
3. For a full suite, write `01` before `02`, and `02` before `03`. Fill the
   assumptions and change-impact tables in `01`; fill the failure-mode and
   security sections in `02` for medium/high risk.
4. Name tests with their requirement ID (`FR1`) so requirement traceability
   can map code → test → verification.
5. Fill the deferred register in `00` as decisions are made.
6. Keep `PENDING.txt` and `HARNESS_ROADMAP.md` as indexes only — they
   summarise, they do not become a second copy of the register.
7. Run `node planning/check-planning.js`, `node planning/check-templates.js`
   and `node planning/check-claims.js`, then record the first review round in
   `03`.

## Check

Run the conformance, template and claim checks before opening a PR:

```bash
node planning/check-planning.js
node planning/check-templates.js
node planning/check-claims.js
node --test planning/check-claims.test.js
```

`check-planning.js` checks migrated suites (those with YAML frontmatter in `00`)
for the rules above: a single deferred register, no `Status:` lines outside
`00`, no legacy `Pending Scope` sections, status evidence, and index labels.
Full suites must have numbered requirements in `01` and a verification-matrix
row for every requirement; light suites own requirements in `00` and the matrix
in `03`. It also validates `template`/`risk` when present, enforces the
full/light layout (`01` for full; no `01`/`02` for light), and checks
light-suite requirement coverage. A `done` suite must have a PR, a dated Results
row and no placeholders, and must live under `planning/DONE/`; a `planned`
suite must not claim an implementation. It also checks that `PENDING.txt` and
`HARNESS_ROADMAP.md` labels and paths agree with `00` (`Plan merged` vs
`Merged`, `DONE/` only for done); a suite with no index row is reported, not
failed. Index validation covers active migrated suites; `DONE/` and `archived/`
rows are historical and are not re-checked. Suite `id` values must be unique
across active, `DONE/` and `archived/` suites; duplicates fail the check. Legacy
suites are skipped, so the historical backlog does not fail.

Active migrated suites (`in_progress`, `in_review`, `done`) also fail on
unresolved `{{...}}` placeholders and on retired model/routing wording
(`IPEE`, `small model`, `7B`, `14B`, `34B`, `Target model`) in any `00`–`05`
document and in the root `planning/0[0-5]_*.md` templates. Output is
`suite: file:line: unresolved placeholder {{TOKEN}}` or
`suite: file:line: retired wording "TERM"`. `planned`, `deferred` and
`cancelled` suites are exempt, as are fenced code blocks (any fence length),
inline code spans (any backtick run) and the `## Results` section. A migrated
suite must use YAML frontmatter, not a legacy `**Status**:` line. Legacy suites
without frontmatter are counted and skipped until `fg-50` migrates them.

`check-templates.js` enforces the template line caps and required sections.

`check-claims.js` verifies the claims that can be expressed as structured
evidence: the `00` Status evidence table, `03` Results/matrix, the deferred
register and the two indexes. It is deliberately separate from
`check-planning.js`: invariants stay there; `check-claims` adds evidence
syntax, index-label and deferred-count checks. It reads files only, makes no
network call by default, skips suites without frontmatter, and writes
`file:line: C<n> fail|warn: message`.

```bash
node planning/check-claims.js               # hard failures and warnings
node planning/check-claims.js --strict      # warnings also fail
node planning/check-claims.js --json        # machine-readable report
node planning/check-claims.js --resolve-remote  # optional PR/commit check via gh
```

Rules `C1`–`C8` are hard failures (done evidence, planned/in-review claims,
matrix coverage, index labels, Status evidence completeness, done placeholders,
missing evidence paths). `C9`–`C13` warn (ambiguous/pending evidence, unknown
follow-up IDs, deferred-count prose, unresolvable remote refs, duplicate IDs,
table-shape drift). Evidence accepts `pending`, `n/a`, `PR #N`, `commit <sha>`,
a local path, a `00`–`05` document reference, and `pending:`/`create:` for
future paths. Duplicate matrix rows warn rather than fail because one
requirement may legitimately have one row per layer. `C6` validates every
Status-evidence row that is present and requires all three columns, but it does
not mandate specific claim names: done suites legitimately use `Plan merged`,
`Plan + implementation`, `Implementation completed` and `Suite closed`
variants, while `check-planning.js` still requires the table itself. It never
interprets design prose; the reviewer and human still own design correctness.

## Suite matrix verification (fg-152)

`node planning/verify-matrix.js` is an opt-in runner for a suite's `03`
Verification matrix. It parses requirement rows, preflights referenced test
files and requirement IDs, and runs only allowlisted local commands with
`shell: false` (no shell, no network by the runner). Unknown runners, shell
metacharacters, path traversal and commands without a runnable inline-code span
fail closed before execution.

```bash
node planning/verify-matrix.js --suite fg-152 --dry-run
node planning/verify-matrix.js --suite fg-152 --json
node planning/verify-matrix.js --suite fg-152 --timeout 600
bash scripts/verify-local.sh --matrix fg-152
```

The matrix `Command` column lists runnable commands in backticked inline code:
`npm test -- ...` (from `cd backend|frontend`), `npx jest|vitest ...`,
`node --test ...`, `node planning|scripts/<file>.js`, `bash scripts/<file>.sh`
or `mvn [-B|-q|-ntp|-o] test`, optionally prefixed by one
`cd <safe-relative-dir> &&`. Flags outside the small allowlist (for example
`--import`, `--config=/path`, `--prefix=..`, `-D...`) are rejected.
Prose outside code spans (for example `+ live`) is ignored. `--dry-run` never
spawns commands; `--json` reports per-command status, exit code, duration and
bounded output tails. The runner intentionally does not replace agent/human
review judgment: merge-time gates and `check-claims.js` remain independent.

## Migrating an older suite

Older suites duplicate the pending-scope table in `01`/`02`/`03`/`04`, restate
acceptance in `04`, and carry a status line in every file. To migrate:

1. Merge every unique deferred item from those tables into `00`'s register.
2. Replace the copies with `See 00 → Deferred register.`
3. Delete the `04` acceptance/out-of-scope copies; link to `01`/`00`.
4. Delete status/date lines from `01`–`04`; keep them only in `00`.
5. Leave `DONE/` and `archived/` untouched — they are historical records.
