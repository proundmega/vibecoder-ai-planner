# 01 — Requirements (fg-149)

## Problem

Only the green path was proven live. There is no repeatable way to create a
deterministic Jenkins failure for a ticket SHA, confirm the exact-SHA gate and
autonomy check fail closed, verify reviewer/fix prompt context carries only
bounded redacted failure logs, or confirm a subsequent fix SHA returns the
gate to green.

## Goals and non-goals

**Goals:** provide a deterministic, disposable live failure mechanism and
runbook/script; verify merge/autonomy gates block on failed/missing/pending
Jenkins checks; exercise reviewer/fix context with bounded redacted failure
logs; confirm a new fix SHA triggers a green build; record UI/build-status and
cleanup evidence.

**Non-goals:** production failure injection, multi-provider CI, post-merge
verification (`fg-140` D2), or changing merge queue semantics.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | A disposable Jenkins job can be configured to fail deterministically for a SHA/commit without changing production jobs. | The drill needs a different failure fixture or mock. | Script dry-run/configuration test and live job setup. | open |
| A2 | Reviewer and fix worker paths can be exercised on a disposable project/ticket with approved model spend and cleanup. | Drill may need staged review/fix triggers or manual step. | Existing `ReviewWorker`/`FixWorker` integration and pilot setup. | open |
| A3 | Local Jenkins refresh remains outbound-only; polling/reconciler observes failed builds without inbound webhook. | A callback simulator is needed; still not a public IP. | `fg-140`/`fg-146` behavior and live build evidence. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Provide a documented deterministic failure mechanism/script (`CI_SMOKE_FAIL` / job override or repo marker) that makes a broker-triggered Jenkins build fail for a disposable ticket head without exposing secrets and restores config after the drill. | Shell/unit test verifies parameter/config creation/restore and dry-run; live drill records a failed Jenkins build for the exact SHA. |
| FR2 | Live drill verifies a failed Jenkins build at the reviewed head makes merge/autonomy check evidence fail closed (`failure`/`ci_not_green`), blocks merge enqueue, and prevents stale/old SHA success from passing. | Recorded API evidence from `/git/:ticketId/review/checks` and merge/autonomy responses shows blocked/failed state; focused gate tests remain green. |
| FR3 | Reviewer/fix worker receives bounded redacted Jenkins failure context through the broker (CI log read audited, clip length bounded) and a fix commit produces a new head SHA with a green Jenkins build, after which gate evidence turns success. | Live DB/audit evidence shows `ci.log_read`, reviewer/fix attempt/messages with no raw token, new `ci_builds` success at fix SHA and gate success. |
| FR4 | Record a live UI/build-status check (Project Detail CI panel/config status and ticket review/checks surface) and cleanup evidence: disposable PR/branch/job/config removed or explicitly retained, secrets absent from logs/messages/audit. | Checklist in runbook + `03` Results records UI check, cleanup status and sentinel scan; no secret sentinel appears in DB/logs/prompts. |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Secret safety: Jenkins token, webhook secret, provider key and GitHub credentials never appear in prompts, ticket messages, logs, audit rows or `03` evidence; logs are bounded/redacted. | Sentinel scan over DB/logs/artifacts returns clean; CI client tests cover bounds/redaction. |
| NFR2 | Drill isolation and cleanup: disposable project/ticket/job/PR only; no shared production data; failed/drill Jenkins jobs removed or documented; no lingering runtime/lease. | Cleanup checklist executed and recorded; disposable IDs deleted or retention stated. |
| NFR3 | Bounded and non-destructive: timeouts, one active build per SHA, no broad Jenkins/Docker cleanup; drill script refuses production URLs/project IDs without explicit flag. | Script guard tests and live evidence respect bounded timeout/queue state. |

## In scope

- Failure drill script/runbook and sample Jenkinsfile failure hook.
- Live gate/reviewer/fix/UI/cleanup validation and evidence recording.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | None expected; uses existing CI/gate/review APIs. | Route/gate regression tests |
| Database/migrations | None. | — |
| Frontend | No required code; live UI verification only (panel component tests already exist). | `projectCiPanel.test.ts` + live check |
| Agent/harness | Exercises existing `CiClient`/review/fix context; no credential contract change. | Agent tests + live evidence |
| Permissions/auth | Uses disposable project runtime grants; no new permissions. | Existing route tests |
| Background jobs/external calls | Creates a disposable Jenkins failure and fix build via broker; uses polling reconciliation. | Live evidence + existing reconciler tests |
| Downstream tickets | Validates `fg-140`, `fg-31`, `fg-32`, `fg-36` integration; no contract changes. | Cross-reference |
| Rollback | Restore any temporary Jenkins job/config and delete disposable PR/branch/project; no schema rollback. | `02` Rollout |

## Out of scope

- Production failure injection, parallel drift/anomaly drills, or non-Jenkins
  providers (`00` D1).

## Dependencies

- Depends on: `fg-140`, `fg-31`, `fg-32`, `fg-36`, `fg-141`, `fg-142`, `fg-143`, `fg-147`.
- Blocks: closeout of live CI rollout confidence.
