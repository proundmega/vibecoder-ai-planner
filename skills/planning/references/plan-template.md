# Plan: <title>

> Replace every `<...>` placeholder. A plan with placeholders is not ready.

Status: planned | in progress | in review | done
Risk: low | medium | high
Template: light | full

## Why

<The failure or gap, who is affected and what changes.>

## Requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | <what the system must do> | <observable pass/fail condition> |
| NFR1 | <safety, performance, compatibility or operability constraint> | <observable condition> |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | <what must be true> | <what breaks if it is false> | <test, monitor or accepted risk> |

If none: *None — <one-line reason>.*

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API / contracts | <none or what changes> | |
| Data / migrations | <none or what changes> | |
| UI / client | <none or what changes> | |
| Jobs / external calls | <none or what changes> | |
| Permissions / auth | <none or what changes> | |
| Rollback | <revert, migration rollback or feature flag> | |
| Downstream work | <none or owner> | |

## Verification

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | unit / integration / e2e | `<path>` | <name> | `<command>` |

Every requirement gets at least one row. Name tests with the requirement ID.

## Deferred

| ID | Item | Follow-up | State |
|---|---|---|---|
| D1 | <deliberate omission> | <owner or ticket> | open |

States: `open`, `scheduled`, `done`, `dropped`.

## Waivers

| Req | Reason | Expiry | Approver |
|---|---|---|---|
| | | | |

If none: *None.*

## Decisions

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | <question> | <A / B> | <A> | |

If none: *No decisions require user input; the plan follows existing patterns.*

## Gates

**Ready for code**

- [ ] Risk class and plan shape are explicit.
- [ ] Every requirement has a testable acceptance condition.
- [ ] Assumptions and change impact are complete.
- [ ] Verification covers every requirement.
- [ ] No blocking decision is unanswered.
- [ ] High-risk design sections exist.

**Done**

- [ ] The implementation is merged.
- [ ] Every requirement maps to code, a test and passing evidence.
- [ ] The results row is dated and the deferred register is current.

## Results

| Date | Commit | Verification | Outcome |
|---|---|---|---|
| | | | |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | | | | |

## Full plan split

For a full plan, keep one owner per fact:

- **Requirements** — problem, goals/non-goals, `FR`/`NFR`, assumptions, change
  impact, dependencies.
- **Design** — current state, chosen approach, alternatives, data model, API
  contract, failure modes, security, performance, risks, rollout.
- **Implementation** — ordered slices, per-file changes, verification matrix,
  review record, results.
