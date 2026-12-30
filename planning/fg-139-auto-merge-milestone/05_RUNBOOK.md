# 05 — Runbook (fg-139)

Operational procedure for the fg-139 pre-canary evidence gate, the live shadow
smoke (D14) and staged canary enablement. Status lives in `00`; requirements
and the evidence gate are in `01`/`02`; verification is in `03`.

> **D14 status:** the code and rollout controls are implemented, and the live
> shadow smoke ran in the local disposable pilot on 2026-12-30 (summary in
> `03` Results): an enrolled reviewer runtime completed the spec-review and
> estimator passes on a `shadow` project, recorded a shadow `downgraded`
> decision, and a human super_admin recorded platform-wide `shadow_smoke`,
> `calibration` and `security_review` evidence with future expiry. The
> platform rollout stage remains `off` and the canary allowlist remains empty
> pending a human canary enablement decision; any missing/expired evidence
> still blocks the canary tiers (`CANARY_NOT_ENABLED` or
> `409 CANARY_EVIDENCE_MISSING`). This runbook is a procedure, not evidence.

## 1. Prerequisites

- Migrations `085_autonomy_canary.sql` and `086_autonomy_allow_decision.sql`
  applied (`npm run db:migrate` in `backend/`).
- `AUTONOMY_GLOBAL_KILL_SWITCH=false` in the backend environment; otherwise the
  env switch fails closed and stops autonomy regardless of the DB row.
- A project whose autonomy tier is `shadow` (`PUT /projects/:id/autonomy-policy`
  with the project tier set to `shadow`), an enrolled reviewer runtime with a
  `planner`/`reviewer` project grant, and a repository on a provider whose merge
  API is supported (GitHub first; local/SSH remains human-merge only).
- A human with `super_admin` for platform-wide evidence, rollout stage and the
  canary allowlist. Project evidence and policy changes require human JWT
  project access (`PROJECT_UPDATE`); an agent credential cannot record evidence
  or change the stage/allowlist.

## 2. Inspect current state

```bash
# Platform controls (super_admin)
curl -s "$BACKEND/api/v1/autonomy/global-control" \
  -H "Authorization: Bearer $SUPER_ADMIN_JWT"

# Platform-wide evidence gate (super_admin) -- required before stage advance
curl -s "$BACKEND/api/v1/autonomy/canary-evidence" \
  -H "Authorization: Bearer $SUPER_ADMIN_JWT"

# Project canary readiness (project member/super_admin)
curl -s "$BACKEND/api/v1/projects/$PROJECT_ID/autonomy/canary" \
  -H "Authorization: Bearer $JWT"

# Project evidence (project member/super_admin)
curl -s "$BACKEND/api/v1/projects/$PROJECT_ID/autonomy/canary-evidence" \
  -H "Authorization: Bearer $JWT"
```

`canaryState.allowed.auto_approve` / `allowed.auto_merge_low_risk` are the
effective answers: both require the allowlist, the matching global stage,
current evidence and no active kill switch. A project row can satisfy the
project allowlist gate, but advancing the global stage checks **platform-wide**
records (`project_id IS NULL`) only.

Useful database checks:

```sql
SELECT kind, project_id, status, expires_at, recorded_at
  FROM autonomy_canary_evidence
 ORDER BY recorded_at DESC;

SELECT mode, decision, count(*)
  FROM autonomy_decisions
 WHERE created_at >= date_trunc('day', NOW())
 GROUP BY mode, decision
 ORDER BY mode, decision;

SELECT id, ticket_id, status, error_code, merge_commit_sha
  FROM merge_queue
 ORDER BY enqueued_at DESC
 LIMIT 20;

SELECT id, ticket_id, merge_commit_sha, revert_incident_id
  FROM autonomy_decisions
 WHERE revert_incident_id IS NOT NULL;
```

## 3. D14 live shadow smoke and calibration

1. Confirm the project is in `shadow`, both kill switches are off and the
   reviewer runtime is enrolled and healthy.
2. Let the reviewer runtime run the spec-review and estimator passes on at
   least one planning ticket (or exercise the ticket through the normal review
   flow), and have the project reviewer record the shadow decision with
   `POST /api/v1/tickets/:ticketId/autonomy/decide` and body `{}`. The separate
   final-diff re-score is
   `POST /api/v1/tickets/:ticketId/autonomy/final-diff`. Verify
   `autonomy_decisions` rows exist with `mode = 'shadow'` and `decision` in
   (`would_merge`, `downgraded`). (`human` is recorded for `off` or failed
   canary keys, not for `shadow`.)
3. Summarize the observed shadow decisions and a sampled human review window
   (shadow would-merge vs actual human/downgraded outcomes and false positives;
   see FR6/A6 in `01`). Record the summary as a human-readable JSON object in
   the evidence payload — include the reviewed SHAs, ticket ids, counts,
   sampling method and observed date.
4. Record **platform-wide** evidence so the stage can advance. The
   `expiresAt` must be in the future and the records are append-only:

```bash
curl -s -X POST "$BACKEND/api/v1/autonomy/canary-evidence" \
  -H "Authorization: Bearer $SUPER_ADMIN_JWT" \
  -H "Content-Type: application/json" \
  -d '{
    "projectId": null,
    "kind": "shadow_smoke",
    "evidence": {
      "projectId": 1,
      "runtimeId": "3",
      "ticketIds": [42],
      "decisions": { "would_merge": 1, "downgraded": 0 },
      "observedAt": "2026-12-15T00:00:00Z"
    },
    "expiresAt": "2027-03-15T00:00:00Z",
    "reason": "D14 live shadow smoke"
  }'
```

Record `calibration` the same way with the summarized window counts. A
`security_review` record must be recorded by a human `super_admin` (the route
returns `403` for other callers; the service rejects non-human actors).

5. Verify `GET /api/v1/autonomy/canary-evidence` returns `gate.ok = true` with
   all three kinds in `evidence` and no `missing` items.

## 4. Canary enablement (only after FR6 evidence)

1. Add the target project to the allowlist as `super_admin`
   (`PUT /api/v1/autonomy/canary-projects/:projectId` with
   `{"enabled":true,"reason":"..."}`). Enabling requires current evidence for
   the project (platform-wide records satisfy it).
2. Advance the global stage as `super_admin`:
   `PUT /api/v1/autonomy/global-control` with
   `{"rolloutStage":"auto_approve","reason":"..."}`. A stage advance requires
   current platform-wide evidence and returns `409 CANARY_EVIDENCE_MISSING`
   otherwise.
3. Set the project tier as a project admin:
   `PUT /api/v1/projects/:projectId/autonomy-policy` with
   `{"mode":"auto_approve"}`. A canary tier write runs `assertCanaryMode` and
   returns `409 CANARY_NOT_ENABLED` unless the stage, allowlist and evidence
   all agree.
4. For `auto_merge_low_risk`, complete the same evidence steps, advance the
   global stage to `low_risk`, enroll a distinct `merger` runtime with a model
   tagged `merger` and project grant, then set the project tier to
   `auto_merge_low_risk`. The merger only requests
   `POST /api/v1/git/:ticketId/review/merge`; the backend re-checks keys, actor
   separation, final-diff, reviewed SHA, daily cap and queue.
5. Watch `autonomy_decisions`, `merge_queue`, `revert_incident_id` and the
   project/global kill switches during the canary window. Do not expand the
   allowlist beyond the first project(s) without the exit criteria (`00` D1).

## 5. Recover / rollback

The global or project **kill switch** is the immediate stop for queued work:
`MergeQueueService` re-checks the effective kill switch for a claimed autonomy
entry before reading the provider review or calling `MergeService`, so a
queued entry fails with `KILL_SWITCH` and makes no provider merge call.

Stage off, allowlist removal and project tier off stop **future** canary
decisions, reviewer auto-approvals, merge requests and canary policy writes,
but the queue worker does not re-check stage, allowlist or project tier. Use a
kill switch (global first) when a queued merge must be stopped, and combine it
with the controls below to return the platform/project to human-only.

```bash
# 1. Global kill switch (super_admin): immediate stop for queued autonomy
# entries and future decisions/requests. Wins over project policy.
curl -s -X PUT "$BACKEND/api/v1/autonomy/global-control" \
  -H "Authorization: Bearer $SUPER_ADMIN_JWT" \
  -H "Content-Type: application/json" \
  -d '{"killSwitch":true,"reason":"canary incident"}'

# 2. Return the global stage to off and remove the canary allowlist entry
# (super_admin). These stop future stage-gated work; keep the kill switch
# active to stop already-queued entries.
curl -s -X PUT "$BACKEND/api/v1/autonomy/global-control" \
  -H "Authorization: Bearer $SUPER_ADMIN_JWT" \
  -H "Content-Type: application/json" \
  -d '{"rolloutStage":"off","killSwitch":true,"reason":"canary incident"}'

curl -s -X PUT "$BACKEND/api/v1/autonomy/canary-projects/$PROJECT_ID" \
  -H "Authorization: Bearer $SUPER_ADMIN_JWT" \
  -H "Content-Type: application/json" \
  -d '{"enabled":false,"reason":"canary incident"}'

# 3. Return the project itself to human-only (project admin); its kill switch
# is immediate for queued entries on that project.
curl -s -X PUT "$BACKEND/api/v1/projects/$PROJECT_ID/autonomy-policy" \
  -H "Authorization: Bearer $JWT" \
  -H "Content-Type: application/json" \
  -d '{"mode":"off","killSwitch":true,"reason":"canary incident"}'
```

- **Missing/expired evidence (`409 CANARY_EVIDENCE_MISSING`)**: record new
  append-only evidence with a future `expiresAt`; never update or delete old
  evidence rows.
- **Reviewer auto-approval blocked (`409 CANARY_NOT_ENABLED` or
  `AUTO_APPROVE_BLOCKED`)**: the ticket stays in `review`; a human must approve
  the transition (human `/review/approve` bypasses the reviewer-only gate) or
  fix the gate failure.
- **Merge request blocked (`FINAL_DIFF_BLOCKED`, `AUTO_MERGE_BLOCKED`,
  `HEAD_NOT_APPROVED`, `TICKET_NOT_APPROVED`, `ACTOR_SEPARATION_FAILED`,
  `AUTO_MERGE_QUOTA`)**: the request is rejected before enqueue, so no queue
  entry is created; fix the condition or use the human merge path. Never waive
  the fixed security-sensitive baseline.
- **Kill switch (`KILL_SWITCH`)**: a new request is rejected and creates no
  queue entry; an already-queued autonomy entry stopped by the worker does
  exist and is marked `failed` with `error_code = 'KILL_SWITCH'` (no provider
  merge call). Clear the switch and re-check the conditions before
  re-enqueueing.
- **Post-merge failure**: let `PostMergeVerificationService` /
  `PostMergeRollbackService.rollback` run; verify the incident is linked via
  `autonomy_decisions.revert_incident_id` and the ticket reopened for human
  attention. Do not re-enqueue the reverted commit automatically.

## 6. Review evidence

| Check | Command / signal | Expected |
|---|---|---|
| Stage gate | `GET /api/v1/autonomy/canary-evidence` (super_admin) | `gate.ok = true`; all three kinds current |
| Project gate | `GET /api/v1/projects/:id/autonomy/canary` | `keysAllowed`/`allowed` match desired tier; `killSwitch = false` |
| Shadow decisions recorded | SQL query in §2 | rows with `mode = 'shadow'` and decisions `would_merge`/`downgraded` |
| Auto-approve hook | reviewer `POST /tickets/:id/review/approve` on canary project | `auto_approve`/`allow` decision metadata, or 409 human fallback |
| Merge/revert links | SQL queries in §2 | decision/queue/merge commit; `revert_incident_id` on rollback |
| Kill switch | set global switch on, process queue | queued autonomy entry fails `KILL_SWITCH`; no provider merge call |

## 7. Do not

- Treat this runbook, a green test suite, or a shadow decision as FR6 evidence;
  evidence must be a human-recorded summary with a real shadow smoke.
- Record a `security_review` as an agent or non-super_admin.
- Update/delete `autonomy_canary_evidence` rows to extend expiry; append a new
  record instead.
- Enable a canary tier while the global stage, allowlist, project tier or any
  evidence record is missing/expired, or while either kill switch is active.
- Auto-merge security-sensitive paths or bypass the human fallback for a
  blocked/failed gate.
