---
name: Plan a Change
description: Turn a request into a right-sized, testable plan before code is written. Use when starting a feature, bug fix, refactor or other non-trivial change, or when deciding how much planning and design a task needs.
---

# Plan a Change

Produce a plan that is small enough to use and specific enough to verify. The
plan is a contract for implementation and review, not a document to fill.

## 1. Right-size the plan

Classify the change before writing anything. Do not use a full design for a
low-risk fix; do not start a high-risk change with a light plan.

| Risk | Typical change | Plan |
|---|---|---|
| Low | Docs, tests only, or a mechanical single-layer fix | Light: one short plan |
| Medium | One layer with a behavior or contract change | Light; full if the root cause is uncertain |
| High | API or database contract, auth or permissions, migration, agent or automation boundary, secrets, concurrency, security, CI or infrastructure | Full: requirements, design and implementation plan |
| Multi-layer | Any change that touches more than one layer | Full, even when each layer looks low risk |

If a high-risk trigger appears after planning starts, stop and promote the
plan. Ceremony should match risk, not habit.

## 2. Minimum contents

Every plan, light or full, needs:

- **Why** — the failure or gap, who is affected and what changes.
- **Requirements** — numbered `FR1`, `FR2`, … and `NFR1`, …, each with a
  testable acceptance condition.
- **Assumptions** — what must be true, the impact if it is wrong and how it will
  be validated.
- **Change impact** — API, data, UI, jobs, permissions, deployment, rollback and
  downstream work.
- **Verification** — at least one test or command per requirement.
- **Deferred work** — deliberate omissions and follow-ups in one register.
- **Waivers** — any missing or partial requirement with a reason, expiry and
  human approver.
- **Decisions** — anything that blocks implementation, with options and a
  recommendation.
- **Gates** — what must be true before code starts and before the work is done.
- **Results and review record** — dated verification and the review rounds,
  updated during implementation.

A full plan also records the current-state audit, the chosen design and
alternatives, data/contract changes, failure modes and recovery, security
considerations for medium/high risk, risks, performance, rollout and an ordered
per-file change list. Add exact test cases when they remove ambiguity.

## 3. Write requirements that can be checked

- `FR` is behavior the system must do. `NFR` is a safety, performance,
  compatibility or operability constraint.
- Acceptance is observable: a pass/fail condition, not “implement X”.
- Keep IDs stable. Tests, the verification matrix and review records use them.
- Give every constraint that can fail its own ID.
- If a requirement cannot be tested, split it until it can, or record an
  explicit waiver with a reason and expiry.

## 4. Record assumptions and impact honestly

Assumptions table: assumption, impact if wrong, validation or evidence.

Change impact table: area, impact, evidence or owner.

If the change alters a shared contract (identity, schema, roles, deployment
shape or provider config), list the affected plans and update them or add a
relationship note.

If there are none, write “None — <reason>”; do not leave blanks. An assumption
that cannot be validated becomes an accepted risk in the deferred register, not
a silent hope. An agent may draft these rows; a human validates an assumption
or accepts the risk.

## 5. Design only what the change needs

- Audit the current state before proposing a new file, service or component.
- Prefer extending an existing path over creating a parallel one.
- For a full plan, record the alternatives and why the chosen shape wins.
- For medium/high risk, list failure modes with detection, mitigation/test and
  operator action. Cover authentication, authorization, input validation,
  secrets, audit and data exposure.
- Put each fact in one place. Link to the owner instead of copying tables.
- Delete sections that do not apply. Do not leave `TBD` or placeholder sections.

## 6. Plan verification before coding

Use a verification matrix:

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | unit / integration / e2e | `path` | name | `command` |

Every requirement gets at least one row. Name tests with the requirement ID.
Plan test-first: create the failing test or stub before production code. For a
bug, plan the regression test that proves the bug existed.

A suite-level “all green” is not requirement coverage.

## 7. Gates

**Ready for code:**

- [ ] The risk class and plan shape are explicit.
- [ ] Every requirement has a testable acceptance condition.
- [ ] Assumptions and change impact are non-empty or explicitly `n/a`.
- [ ] The verification matrix covers every requirement.
- [ ] No blocking decision is unanswered.
- [ ] High-risk design sections exist (failure modes, security, rollback).

If a decision blocks the plan, stop and ask. Do not encode a guess as a
requirement.

**Done:**

- [ ] The implementation is merged and a dated results row exists.
- [ ] Every requirement maps to code, a test and passing evidence.
- [ ] Every claim (“implemented”, “merged”, “verified”) cites a PR, commit,
  command or test.
- [ ] The deferred register is current.

A planning PR is “plan merged”, not `done`.

## Light plan template

Read `references/plan-template.md` for a copy-ready light plan. For a full plan,
keep the same content but split it into requirements, design and implementation
documents. The verification matrix and deferred register still have one owner.

## Handoff

Before coding, summarize the risk class, key requirements, invalidating
assumptions, verification commands, open decisions and the files likely to
change. Hand off only when the readiness gate passes. If implementation finds
the plan is wrong, update the plan first.

## Anti-patterns

- A full template for a one-line fix, or a light plan for a migration.
- Requirements like “improve performance” with no threshold.
- Tests that assert implementation details instead of behavior.
- Duplicated requirement or impact tables in several documents.
- “Tests pass” with no command or reviewed SHA.
- Deferred work hidden in prose instead of the register.
- Starting code with an unanswered blocking decision.
