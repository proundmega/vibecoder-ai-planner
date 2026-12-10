# 03 — Implementation (fg-50)

> **Owns:** work order, per-file changes, verification matrix, review record,
> results.
> **Not here:** design rationale (`02`), status (`00`).

## Plan

1. **Lifecycle cleanup** — move done suites to `DONE/`, update indexes, add the
   active-done checker rule — verify: `node planning/check-planning.js`.
2. **Template drift guard** — add the required-heading/banned-phrase test for
   repo and product templates (`00`–`04`, including risk sections and the
   lightweight `00`) — verify: `node --test planning/check-planning.test.js`
   and `cd backend && npm test -- templateService`.
3. **Active-suite rules** — add retired-wording, legacy-status and frontmatter
   checks scoped to `in_progress`/`in_review`/`done`; exempt `planned`,
   `deferred`, `DONE/`, `archived/`, `lightweight/` and legacy suites; ignore
   fenced examples and the Results table — verify:
   `node planning/check-planning.js`.
4. **Index validation** — generate or strictly validate
   `PENDING.txt`/`HARNESS_ROADMAP.md` rows — verify: `node planning/check-planning.js`.
5. **`04` lifecycle** — update the template and planning README to mark it as
   execution-time only — verify: `node planning/check-planning.js`.
6. **Repository self-check** — add a test that runs the checker against the
   repository root and asserts exit 0 — verify:
   `node --test planning/check-planning.test.js`.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `planning/` completed suites | MOVE | Move `status: done` suites into `DONE/` without rewriting content |
| `planning/check-planning.js` | MODIFY | Add lifecycle, scoped wording/frontmatter and index checks; keep the `lightweight` exemption already added in this PR |
| `planning/check-planning.test.js` | MODIFY | Add fixtures/tests for the new rules, legacy reporting and the repository self-check |
| `planning/README.md` | MODIFY | Document the lifecycle, template drift, scope/exemptions and `04` rules |
| `planning/00_ARCHITECT_CHECKLIST.md` | MODIFY | Keep readiness/risk gates aligned |
| `planning/01_ARCHITECT_REQUIREMENT.md` | MODIFY | Keep assumptions and change impact aligned with the product `01` template |
| `planning/02_ARCHITECT_DESIGN.md` | MODIFY | Keep failure modes and security considerations aligned with the product `02` template |
| `planning/lightweight/00_ARCHITECT_CHECKLIST.md` | MODIFY | Add the lightweight assumptions/change-impact sections |
| `planning/04_SPECIFICATION.md` | MODIFY | Mark the spec as execution-time only |
| `backend/src/services/TemplateService.js` | MODIFY | Align the `04` product template with the canonical wording |
| `frontend/src/views/phases/PhasePlanning.vue` | MODIFY | Keep the product label aligned with the template |
| `frontend/src/views/TicketDetail.vue` | MODIFY | Keep the template description aligned |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Regenerate or validate status rows |

## Dependencies

- `fg-48` owns evidence/claim checks; this ticket owns structure, lifecycle and
  template drift.
- `fg-49` owns unresolved-placeholder detection and its expected output; this
  ticket reuses its status/fence/Results scope for retired wording.
- `fg-45` owns the risk-section policy; this ticket keeps the templates aligned
  with it.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Node script | `planning/check-planning.test.js` | `FR1 active done suite fails; moved suite passes` | `node --test planning/check-planning.test.js` |
| FR2 | Backend unit | `backend/src/__tests__/templateService.test.js` | `FR2 repo/product 00–04 required headings agree in both directions (explicit product-only allowlist), including assumptions/change impact/failure modes/security and lightweight 00 assumptions/change impact; the legacy Status line is banned` | `cd backend && npm test -- templateService` |
| FR3 | Node script | `planning/check-planning.test.js` | `FR3 retired wording in an in-progress suite fails; planned, DONE/ and legacy fixtures pass/report separately; fenced/inline examples pass` | `node --test planning/check-planning.test.js` |
| FR4 | Node script | `planning/check-planning.test.js` | `FR4 legacy **Status** planned suite fails; legacy done fixture passes` | `node --test planning/check-planning.test.js` |
| FR5 | Node script | `planning/check-planning.test.js` | `FR5 mismatched label/path fails; missing row is reported; stacked emphasis is matched` | `node --test planning/check-planning.test.js` |
| FR6 | Docs | `planning/README.md`, `planning/04_SPECIFICATION.md` | `FR6 execution-only wording present` | `node planning/check-planning.js` |
| FR7 | Node script | `planning/check-planning.test.js` | `FR7 repository self-check exits 0` | `node --test planning/check-planning.test.js` |
| NFR1 | Node script | `planning/check-planning.test.js` | `NFR1 repeated runs deterministic; no network` | `node --test planning/check-planning.test.js` |

## Verification commands

```bash
node planning/check-planning.js
node --test planning/check-planning.test.js
cd backend && npm test -- templateService
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the checker rules, template drift and fixtures. | — | — |
| 1 | independent reviewer (#482) | Stacked `~~**id**~~` rows were not matched (false `fg-53` missing-row report); some status pairs still accepted a contradicting index label. | Stacked emphasis added; `ALLOWED_LABELS` covers every pair with fixtures; `fg-53` closed as merged (#174/#175) and moved to `DONE/`. | approved; merged as #482 (`f90c04c8`) |
| 2 | independent reviewer (#485) | Drift test was one-way; product `02` kept duplicate legacy risk sections; product `04` restated risk sections; a stale slice-1 Results row remained. | Removed the duplicates; two-way drift test with an explicit product-only allowlist and a synthetic failure; stale row deleted. | approved; merged as #485 (`36191e7e`) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-09 | `4d549f4c` (slice 1; review fixes on this branch) | 22/22 `check-planning` tests; repo 9 migrated + 39 legacy, 0 failures | Slice 1 (FR1, FR3, FR4, FR5): active `done` suites fail outside `DONE/`; started suites and root `00`–`05` templates reject retired wording; migrated suites reject legacy `**Status**` lines; index rows are matched in both formats (including `~~**id**~~`) and the row label must not contradict `00` across every status pair. Review fix: `fg-53` was merged in #174/#175, so it was closed with evidence and moved to `DONE/` instead of being reported as a missing row. Templates and the `04` lifecycle remain for slice 2 (FR2, FR6). |
| 2026-12-09 | `4a3059a3` | 22/22 `check-planning` tests; repo 9 migrated + 39 legacy, 0 failures | Review fixes: stacked `~~**id**~~` rows are matched, every status pair rejects a contradicting index label, retired plurals are caught, `fg-53` was closed as merged (#174/#175) and moved to `DONE/`, and README documents active-only index validation. |
| 2026-12-09 | `c8ea0e57` (slice 2) | 207 backend suites / 2982 tests; 22/22 `check-planning` tests; 9 migrated + 39 legacy, 0 failures | Slice 2 (FR2, FR6): product `00` teaches YAML frontmatter and Status evidence; product `02` gains Review focus, `03` gains Review record, `04` gains Review notes plus execution-time ownership. The backend drift test compares repo/product `00`–`04` headings, including the `01` assumptions/change-impact and `02` failure/security sections and the lightweight `00`. README and `04` document that code/tests are authoritative after execution; the frontend spec label says the same. |
| 2026-12-09 | `9c87fcb9` | 23/23 `check-planning` tests; 9 migrated + 39 legacy, 0 failures | Review follow-ups: `indexLabel` no longer falls back to the row description (a description that merely says "Complete" or "Merged (#N)" is not a status label; fixture added), and the `fg-53` closeout docs now mark the gates, round 4 and the historical prose as merged (#174/#175). |
| 2026-12-09 | `35def670` | 3 backend suites / 71 tests; 23/23 `check-planning` tests; 9 migrated + 39 legacy, 0 failures | Review fixes: removed the duplicate legacy `Failure handling & recovery`/`Security` sections from product `02` and the risk sections from product `04`; the drift test is now two-way with an explicit product-only allowlist and a synthetic product-only heading fails it; `TicketDetail.vue` uses the execution-time label; the stale slice-1 Results row is removed. |
| 2026-12-10 | `36191e7e` | Merged #482 (`f90c04c8`) + #485 (`36191e7e`); 23/23 `check-planning` tests; 10 migrated + 39 legacy at `36191e7e` and 8 at this closeout head, 0 failures; check-claims 0 failures / 2 warnings; templates 8; backend 207 suites / 2984 tests | Merged; closes fg-50. Legacy staged migration (D1), placeholder auto-fix (D2) and generated indexes (D3) remain deferred. |
