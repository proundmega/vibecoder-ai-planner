---
id: "fg-50"
title: "Planning Template Hygiene"
status: done
priority: "P1"
effort: "Large"
scope: "Infra"
created: "2026-11-08"
updated: "2026-12-10"
pr: 485
branch: feat/fg-50-planning-template-hygiene
depends_on: ["fg-48", "fg-49"]
---

# 00 — Planning Template Hygiene (fg-50)

> **Owns:** status, status evidence, readiness/completion gates, deferred scope,
> user decisions.
> **Not here:** requirements (`01`), design (`02`), verification matrix (`03`).

## Why this ticket exists

The planning templates now have three kinds of drift:

1. canonical Markdown lives in `planning/` but the product templates in
   `backend/src/services/TemplateService.js` and the frontend labels are
   maintained separately;
2. completed suites remain in the active `planning/` root with stale status
   formats and old `04` wording;
3. `PENDING.txt`, `HARNESS_ROADMAP.md` and `00` frontmatter carry overlapping
   status information, validated only partially by `check-planning.js`.

The result is manual cleanup work every time a template changes, plus active
suites that escape the checker.

## Ticket map

| Doc | Present | Note |
|---|---|---|
| `01_ARCHITECT_REQUIREMENT.md` | ☑ | |
| `02_ARCHITECT_DESIGN.md` | ☑ | |
| `03_ARCHITECT_IMPLEMENTATION.md` | ☑ | |
| `04_SPECIFICATION.md` | ☐ | optional; lifecycle rule is in `01` |
| `05_RUNBOOK.md` | ☐ | |

## Readiness gate (before implementation)

- [x] `01` has numbered requirements with testable acceptance
- [x] `01` has assumptions and change impact; `02` has failure modes, security considerations and the current-state audit
- [x] `03` has a verification-matrix row for every requirement
- [x] The work is docs/checker-only; no runtime behavior change
- [x] Historical `DONE/` and `archived/` content is preserved
- [x] Planned/deferred suites, fenced examples and active legacy suites are explicitly scoped out or reported separately
- [x] A repository self-check test proves the checks pass where they are committed

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | n/a — the suite landed with the review-pipeline docs; #482 and #485 implement it | ☑ |
| Implementation completed | #482 (`f90c04c8`) + #485 (`36191e7e`) | ☑ |
| Verification results | `03` → Results (23/23 tests; 10 migrated + 39 legacy at `36191e7e`, 8 at this closeout head) | ☑ |

A merged planning PR is **plan merged**, not `done`. Set `status: done` only
after the implementation PR is merged and `03` has a dated Results row.

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Migrate legacy suites into the frontmatter/status model in staged batches (eventual; not one pass) | self | Tooling | none | open |
| D2 | Auto-fix trivial template placeholders | fg-49 | Tooling | none | open |
| D3 | Publish generated indexes as a machine-readable artifact | self | Tooling | none | open |

## Decisions needed from the user

| # | Decision | Options | Recommendation | Answer |
|---|---|---|---|---|
| 1 | Single source for model-facing templates | read `planning/` Markdown at build time / keep copies and add a drift test | Drift test first; generation later | |

## Completion gate

- [x] Every requirement is met
- [x] `03` Results has a dated, non-placeholder row
- [x] `status` is `done` only after the implementation PR merged, and `pr` is set
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file

## Notes

This is intentionally a cleanup and enforcement ticket, not a redesign of the
planning document model. Keep the changes reviewable in slices; moving
directories must not rewrite historical content.

**Relationship to #369:** #369 reworks the repository planning templates and adds
`planning/check-templates.js`; it is repo-planning-only. The product copy in
`backend/src/services/TemplateService.js` and the FR2 repo/product drift test
remain in this suite's scope.
