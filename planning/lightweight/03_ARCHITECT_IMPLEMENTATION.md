# 03 — Implementation ({{id}})

> **Light suite:** use with the lightweight `00`; requirements live there.
> Delete optional sections that do not apply.

## Plan

1. **{{Step name}}** — {{what changes}} — verify: {{command or test}}
2. {{...}}

## Per-file changes

| File | Action | Change |
|---|---|---|
| `{{path}}` | CREATE / MODIFY / DELETE | {{what}} |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | {{layer}} | `{{test file}}` | {{name}} | `{{command}}` |
| NFR1 | {{layer}} | `{{test file}}` | {{name}} | `{{command}}` |

Name tests with the requirement ID (`FR1`) so evidence can be mapped. Run
`node planning/check-planning.js` plus the matrix commands.

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | {{primary / second}} | {{finding IDs or none}} | {{commit / change}} | {{new SHA / none}} |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| {{YYYY-MM-DD}} | {{sha}} | {{suite result}} | {{pass/fail}} |
