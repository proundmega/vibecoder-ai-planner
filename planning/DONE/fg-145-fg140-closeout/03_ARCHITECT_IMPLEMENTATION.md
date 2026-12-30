# 03 — Implementation (fg-145)

## Plan

1. Move the `fg-140` suite under `planning/DONE/` and close its frontmatter,
   status evidence, completion gates, review record and Results row — verify:
   planning checks.
2. Update `PENDING.txt` and `planning/HARNESS_ROADMAP.md` rows/path/labels and
   verify active follow-up suites already reference the moved runbook path —
   verify: `check-planning.js` and `check-claims.js`.
3. Recheck no live secrets or test-only artifacts are committed — verify:
   `git diff` review.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `planning/fg-140-jenkins-ci-integration/` | MOVE to `planning/DONE/fg-140-jenkins-ci-integration/` | Archive completed suite. |
| `planning/DONE/fg-140-jenkins-ci-integration/00_ARCHITECT_CHECKLIST.md` | MODIFY | `status: done`, `pr: 583`, status evidence/completion gates and review record. |
| `planning/DONE/fg-140-jenkins-ci-integration/03_ARCHITECT_IMPLEMENTATION.md` | MODIFY | Merge and live smoke results (PR #25, build #7, review evidence). |
| `PENDING.txt` | MODIFY | Row path `DONE/fg-140-...`, label `Merged (#583)`. |
| `planning/HARNESS_ROADMAP.md` | MODIFY | Row path/status `DONE/fg-140-...`, `Merged (#583)`. |
| `planning/fg-141-*` … `fg-148-*` docs | VERIFY | Active follow-up runbook links point at `planning/DONE/fg-140-jenkins-ci-integration/05_RUNBOOK.md`. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Planning | n/a — document checks | Done suite under DONE with matching index labels and no stale pre-move runbook references | `node planning/check-planning.js && node planning/check-templates.js` |
| FR2 | Planning/claims | n/a — document checks | Dated results and claims parse without placeholders/secret leakage | `node planning/check-claims.js` |
| NFR1 | Planning | n/a — document checks | Only planning/index files changed; planning checks pass | `git diff --name-only` + `node planning/check-planning.js && node planning/check-templates.js && node planning/check-claims.js` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | PR #585 | Not separately recorded in suite docs | Merged in PR #585 (`d49f7ccb`); `fg-140` closeout accepted | Merged |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-17 | `6e017b6e` | fg-140 archived under DONE with PR #583 merge (`c9d8ae1f`) and live PR #25 / build #7 evidence; PENDING.txt and roadmap labels reconciled; planning checks passed | PR #585 in review |
| 2026-12-30 | `d49f7ccb` | Merge evidence: PR #585 merged as `d49f7ccb`; existing verification evidence above retained; no new test run recorded | Merged (PR #585); suite moved to `DONE/` and index labels reconciled |
