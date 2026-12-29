# 02 — Design (fg-159)

## Current state

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Repo profile config/editor | yes | `backend/src/services/RepoProfileService.js`, `frontend/src/components/RepoProfileEditor.vue` | No QA enable/required/exercise/timeout block or QA UI fields. |
| Review/fix loop | yes | `agent/.../ReviewWorker.java`, `ReviewTicketProcessor.java`, `backend/src/api/review.js`, `FixDispatchService` | Reviewer is read-only without shell/app exercise; no behavioral QA pass/verdict. |
| Sandboxed runner/job pattern | yes | `Qa`-less `MergeSmokeProcessor.java`, `ReviewWorker`, `SandboxConfig/runner`, `VerificationRunner` | No QA job claim/processor or disposable app-exercise session. |
| Profile/sandbox wiring | yes | `RepoProfileSource`, `SandboxConfig.withRepoProfile`, `DockerSandboxRunner`, `agent/src/main/java/com/vibecode/agent/harness/RepoProfile.java` | QA config not passed/used; agent `RepoProfile` uses strict Jackson (`ignoreUnknown=false`), so adding `qa` requires updating its model/validation/tests or profile fetch fails. |
| QA persistence/API/UI | no | checked `backend/src/api`, `backend/src/migrations` (max `096`), `frontend/src/views/TicketDetail.vue` | No table, routes, events, report panel or rerun control. |

**Key insight:** extend both backend + agent + minimal frontend, reusing existing profile, sandbox, review/fix and provider paths.

## Design summary

1. **Profile config.** Add `qa: { enabled, required, exercise, timeout_minutes }` (defaults `false`, `false`, `[]`, `20`) to the backend schema/validator and the agent's strict `RepoProfile` model, with matching bounds and `RepoProfileTest` deserialization coverage. Existing `setup`, `services`, `env`, `image`, `timeouts` are reused; the profile editor exposes the fields; absent block means disabled.
2. **Queue/lifecycle.** New additive `qa_verifications` row per `(ticket_id, head_sha)` (re-run resets/reuses row). Backend enqueues when an enabled profile's ticket is in `review` with a known PR head SHA (publish/review/head-reconcile hooks); a newer SHA supersedes old rows, closed/archived/non-review tickets cancel queued work. Agent reviewer-grant routes claim one job atomically with a lease/heartbeat, complete/fail with strict bounded payloads. Reaper expires stale claims. Human routes read latest/list and request rerun (permission-scoped). New audit events: `qa.enqueued`, `qa.claimed`, `qa.completed`, `qa.failed` (add to known event types).
3. **Agent QA pass.** Reviewer runtimes poll QA jobs (no new role). `QaWorker` clones the exact PR head into a disposable sandbox with no git write credentials, applies profile image/env/setup/services, and starts `QaTicketProcessor` with a `qaMode` OpenCode config: read/edit/write denied, sandbox read/grep/bash allowed under existing deny rules, no publish/commit/push. Prompt requires booting/exercising changed behavior via profile services + HTTP/CLI + configured `exercise`/E2E commands, recording outputs/exit/status codes, and for bug fixes reproducing on the base ref before verifying PR head (missing base -> `PARTIAL` + reason). Workspace changes are discarded; result parsed strictly, bounded and redacted.
4. **Report/feedback/UI.** Backend stores bounded verdict/report JSON, publishes a sanitized PR report via the existing provider path and exposes latest/list routes. UI shows status/verdict/evidence/limitations and rerun. When `qa.required` is true, existing approval/merge eligibility consults the latest PASS for the approved SHA; `FAIL`/`PARTIAL` can invoke the existing request-changes handoff when configured, bounded by existing fix rounds. QA never approves, merges, deploys or pushes.

## Data model & migrations

```sql
CREATE TABLE qa_verifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  pr_url TEXT,
  base_ref TEXT,
  head_sha VARCHAR(64) NOT NULL,
  profile_id UUID,
  status VARCHAR(16) NOT NULL DEFAULT 'queued', -- queued|claimed|completed|failed|cancelled
  verdict VARCHAR(16),                         -- pass|fail|partial|error
  summary TEXT,
  evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
  claimed_by_runtime BIGINT REFERENCES agent_runtimes(id) ON DELETE SET NULL,
  lease_expires_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  error_code VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  UNIQUE (ticket_id, head_sha)
);
CREATE INDEX qa_verifications_queue_idx ON qa_verifications (status, created_at);
```

- Migration: `backend/src/migrations/097_qa_verifications.sql`; rollback:
  `097_qa_verifications_rollback.sql` (drop table/indexes). Add to `apply.js`
  array order after `096`. No backfill; existing tickets have no QA rows.

## API contract

| Method | Path | Auth | Request | Response | Errors |
|---|---|---|---|---|---|
| GET | `/api/v1/tickets/:ticketId/qa` | JWT project member | — | latest QA row + evidence | 403/404 |
| POST | `/api/v1/tickets/:ticketId/qa/rerun` | JWT update/queue permission | `{}` | queued QA row | 409 if no PR/disabled |
| POST | `/api/v1/harness/qa/claim` | agent runtime reviewer grant | `{runtimeId}` | job or 204 | 403/409 |
| POST | `/api/v1/harness/qa/:id/heartbeat` | claiming runtime | `{leaseSeconds}` | lease expiry | 403/409 |
| POST | `/api/v1/harness/qa/:id/complete` | claiming runtime | `{verdict, summary, evidence}` | completed row | 400/409/413 |
| POST | `/api/v1/harness/qa/:id/fail` | claiming runtime | `{errorCode, summary}` | failed row | 400/409 |

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| App cannot boot / setup missing | profile setup/services fail | non-zero setup/service health timeout | QA records `ERROR` or `PARTIAL` with bounded reason; timeout kills sandbox; test | Fix profile/commands; rerun |
| QA pass hangs/crashes | long exercise / lost runtime | lease + heartbeat expiry; run timeout | Reaper requeues bounded attempts then `failed`; stale completion rejected | Inspect event/run; rerun |
| Stale verdict on new commit | PR head changes during QA | head-SHA check on enqueue/complete | New SHA supersedes old row; completion for old SHA rejected; test | None; latest row shown |
| QA blocks valid change falsely | `PARTIAL` from missing base data | verdict limitations/reason | `PARTIAL` recorded with reason; required gating policy/warn mode; human can override per existing waiver policy | Rerun/add base data |

## Security considerations

- **Auth:** agent routes require a running reviewer-grant runtime bound to the
  job's project/ticket; human routes require ticket/project permissions.
- **Sandbox:** reusable fg-34 sandbox, no host execution, no write/edit tools,
  no git push/commit credentials, profile services/egress policy enforced; app
  output is untrusted and delimited in prompts.
- **Secrets/PII:** QA report/evidence parsed with bounds, passed through fg-42
  redaction before storage/PR comment/UI; sentinel tests verify no secret leak.
- **Cost/abuse:** timeouts, max output/evidence bytes, one active job per SHA,
  rerun rate/permission, model usage recorded against fg-38 budgets.
- **Audit:** enqueue/claim/complete/fail/rerun events with actor/runtime ID only,
  no repo contents or secrets in event metadata.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| No `qa` config on existing projects | QA must not stall reviews | Disabled default; no rows/enqueues when absent. |
| Bug fix without base data/services | Cannot prove reproduction | Record `PARTIAL` + limitation; no fake evidence. |
| Multiple runtimes claim same job | Duplicate token spend | Atomic claim + lease/heartbeat idempotency tests. |
| Large app logs/JSON | Storage/prompt blowup | Byte/char bounds, truncation markers, reject oversized payloads. |

## Review focus

| Area | Why risky | Reviewer check |
|---|---|---|
| Queue/lease transitions | Races between rerun, supersede, claim and complete | SQL/service tests for one claim, stale-SHA/stale-lease rejection |
| Sandbox QA mode | New shell-enabled model path could edit/escape/push | `OpenCodeConfigWriter` tests proving write/edit/push denied; secret sentinel tests |
| Gate integration | Failed QA must not bypass merge/review policy | Route/gate tests for required-pass + existing merge/review suites |
| Report storage/publish | Untrusted app output could leak secrets/markup | Parser/redaction/size-bound tests and UI rendering tests |

## Rollout

1. Add migration + profile/editor + QA service/routes default-off/no-op; tests green.
2. Add agent QA processor/prompt/parser and report publishing behind `QA_VERIFICATION_ENABLED=false`.
3. Enable flag/profile in staging; run HTTP/CLI and bug base-vs-PR passes with evidence, then roll out per project.
4. Rollback: disable flag/profiles, revert agent, run migration rollback; existing paths unchanged.
