# 02 — Design (fg-170)

## Current state

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Ticket schema/API/model | yes | `backend/src/migrations`, `backend/src/models/ticket.js`, `validators/tickets.js`, `controllers/ticketController.js`, `frontend/src/api/tickets.ts`, `TicketEditModal.vue` | No explicit bug-fix signal; QA on agent inferred from title/description regex. |
| QA lifecycle | yes | `backend/src/services/QaVerificationService.js`, migration `097_qa_verifications.sql` | No retry backoff/counter, no quarantine table/cleanup; transient `error`/failed jobs are terminal and reruns have no cooldown. |
| Repo profile QA config | yes | `validators/repoProfiles.js`, `RepoProfile.java`, `RepoProfileEditor.vue`, `frontend/src/api/repoProfiles.ts` | Only enabled/required/exercise/timeout; no bounded retry/quarantine policy. |
| Agent QA processor | yes | `QaTicketProcessor.java`, `agent/.../model/Ticket.java`, `QaJob.java` | Bug-fix detection is keyword-only; ticket model lacks explicit field. |
| Events/audit | yes | `HarnessEventService.js` known types | No `qa.retry_scheduled`, `qa.quarantined`, `qa.quarantine_released` types. |

**Key insight:** extend the existing ticket, strict profile mirror and QA job
rows with additive state; keep all existing defaults such that QA-disabled and
legacy tickets behave as before.

## Design summary

1. **Tri-state bug-fix signal (D4).** Add nullable `tickets.is_bug_fix`. Ticket
   create/update accepts `isBugFix`, `is_bug_fix` (and `bug_fix` alias) boolean
   or `null`; response exposes `isBugFix`. `null`/absent means "unknown, use
   legacy heuristic". The agent `Ticket` maps camel/snake/alias and
   `QaTicketProcessor.isBugFix` returns explicit true/false before falling back
   to the existing bounded keyword regex. Planning/readiness behavior is
   unchanged; the explicit value is normal ticket metadata.
2. **Bounded QA policy (D3).** Extend `qa` profile block with `max_retries`
   (0–2, default 0), `retry_backoff_seconds` (0–3600, default 30),
   `quarantine_threshold` (0–10, default 3, 0 disables quarantine) and
   `quarantine_ttl_minutes` (1–10080, default 60), validated in backend Joi and
   agent strict `RepoProfile.Qa`, normalized defensively by the service, and
   editable in the profile editor.
3. **Project-scoped ticket create.** Reuse the ticket-create validator (optional body `projectId` version) on `POST /projects/:id/tickets` and forward the same tri-state bug-fix signal extraction into `TicketService.create` options.
4. **Retry/quarantine lifecycle.** Add QA columns `retry_count`,
   `failure_streak`, `next_attempt_at`, `last_failure_kind` and
   `qa_quarantines` (unique ticket/head, active/released/expiry fields).
   Retryable outcomes are completed `error` verdicts and failed jobs with
   retryable error codes (`timeout`, `qa_timeout`, `qa_failed`,
   `qa_session_failed`, `publish_failed`, `lease_expired`). On failure:
   increment `failure_streak`; if threshold is reached, terminal `failed`
   (`error_code=quarantined`) and upsert quarantine with expiry; else if
   `retry_count < max_retries` and `attempts < MAX_ATTEMPTS`, atomically requeue with `next_attempt_at` using
   capped exponential backoff (`base * 2^retry_count`, cap 3600s) and emit
   `qa.retry_scheduled`; else terminal failed (`retry_exhausted` when retries
   configured) or the existing completed/error behavior. `claimNext` only
   claims queued rows whose backoff elapsed and that are not under an active
   quarantine. `rerun` releases expired quarantines, rejects active quarantine
   with 409, and resets retry counters on a fresh manual rerun. Expired
   quarantines are released with `qa.quarantine_released` and reset the head
   failure streak. `evaluateGate` unchanged: only completed `pass` passes.

## Data model & migrations

Migration `backend/src/migrations/102_qa_signals.sql` (+ rollback sibling),
registered after `098`:

- `tickets.is_bug_fix BOOLEAN` nullable (tri-state).
- `qa_verifications.retry_count INTEGER NOT NULL DEFAULT 0`,
  `failure_streak INTEGER NOT NULL DEFAULT 0`, `next_attempt_at TIMESTAMPTZ`,
  `last_failure_kind VARCHAR(32)`.
- `qa_quarantines` table: `id UUID`, `project_id`/`ticket_id` FKs cascade,
  `head_sha` checked SHA, `reason`, `consecutive_failures`, `quarantined_at`,
  `expires_at`, `released_at`, `release_reason`, timestamps,
  `UNIQUE (ticket_id, head_sha)`, active partial indexes.

No backfill; existing rows default retry_count/failure_streak to 0 and
is_bug_fix to NULL (heuristic fallback).

## API contract

| Method | Path | Auth | Request | Response | Errors |
|---|---|---|---|---|---|
| POST | `/api/v1/tickets` | existing ticket create | adds optional `isBugFix`/`is_bug_fix`/`bug_fix` boolean or null | Ticket includes `isBugFix` | 400 invalid type |
| PUT | `/api/v1/tickets/:ticketId` | existing TICKET_UPDATE | adds optional tri-state signal | Ticket includes `isBugFix` | 400 invalid type |
| POST | `/api/v1/harness/qa/:qaId/complete` | existing reviewer grant | unchanged; error verdicts may return queued/failed retry/quarantine row | QA row includes retryCount/failureStreak/nextAttemptAt/lastFailureKind | existing 409/400 |
| POST | `/api/v1/harness/qa/:qaId/fail` | existing reviewer grant | unchanged; retryable error codes may return queued row | QA row includes retry metadata | existing 409/400 |
| POST | `/api/v1/tickets/:ticketId/qa/rerun` | existing TICKET_UPDATE membership/rate limit | `{}` | queued QA row | 409 active quarantine / no PR / disabled |

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Retry loop burn | Persistent transient error | `retry_count` bounded by `max_retries` (≤2); `attempts` claim cap remains 3 | `qaRetryPolicy` retry/exhaustion tests | Fix infra or rerun after terminal failure |
| Repeated flaky failures | Same ticket/head fails threshold times | `qa_quarantines` active row + `qa.quarantined` event | Quarantine insert/rerun rejection/expiry release tests | Wait TTL or adjust profile policy; change head SHA |
| Quarantine stuck forever | No cleanup caller | Active partial index + opportunistic `releaseExpiredQuarantines` in claim/rerun plus direct method | Expiry release test with `qa.quarantine_released` event and streak reset | Call release/expiry path; TTL bounded ≤7 days |
| Flaky failure becomes PASS | Retry scheduled row still verdict null; gate only accepts completed pass | `evaluateGate` checks status/verdict; service tests | Retry/queued/quarantine gate non-pass test; required gate unchanged | None; intentional |
| Wrong bug-fix classification | User explicit false/true; legacy keywords | Tri-state column/model; explicit value wins | Agent true/false/absent tests; API/model roundtrip tests | Edit ticket bug-fix signal |
| Legacy profile/agent deserialization failure | New profile fields with strict Jackson | Backend validator defaults + agent mirror fields/bounds tests | `RepoProfileTest`, profile tests | Update backend+agent together; rollback migration |

## Security considerations

- **Auth:** ticket writes keep existing permission/membership checks; QA
  lifecycle routes keep reviewer runtime grants and project/ticket scoping.
- **Input validation:** Joi and agent strict model reject unknown/out-of-range
  policy fields; service re-normalizes/clamps and validates aliases/types.
- **Abuse/cost:** retries bounded to 2, backoff capped at 3600s, attempts still
  bounded, quarantine TTL bounded 1–10080 minutes, no unbounded loops.
- **Audit/privacy:** new events carry IDs/counts/reasons only; summaries and
  evidence continue through existing redaction/size bounds.
- **Truthfulness:** retries/quarantine/error never satisfy required-QA pass;
  only explicit completed `pass` does.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| `max_retries=2` plus claim attempts cap | 4th attempt blocked | Attempts cap 3 matches 1 initial + 2 retries; exhaustion handled at 2 retries |
| Existing rows lack new profile policy | Undefined values | `normalizeQaPolicy` defaults/clamps in service |
| Active quarantine on same head after fix pushed separately | New SHA earns fresh state | Quarantine keyed by ticket_id + head_sha |
| Explicit false set on genuine bug fix | Base reproduction skipped | User-controlled tri-state; explicit and visible in UI/API |
| Manual rerun after terminal failure | Reset retry_count but keeps failure_streak unless quarantine expiry reset | Documented; repeated manual failures can reach threshold |

## Review focus

| Area | Why risky | Reviewer check |
|---|---|---|
| Migration/rollback | Touches tickets and QA lifecycle schema | Migration 102 test, rollback only drops new objects |
| Retry SQL transitions | Races with claim/complete/fail; lease checks | Atomic CASE update under claimed lease; service tests |
| Quarantine expiry/matching | Wrong scope could block unrelated heads | Ticket+head unique scope, expiry release/reset tests |
| Gating | Flaky failure must never become pass | `evaluateGate` test with error/quarantined rows; no gate edit |
| Agent strict profile | Unknown fields throw | Backend/agent field + bounds tests |
| Bug-fix tri-state | Explicit false vs absent fallback | Agent true/false/absent tests and API round-trip |

## Rollout

1. Apply additive migration 102 (or let startup migration run); old tickets keep
   `is_bug_fix=NULL` and existing profiles get default policy (retries off,
   quarantine conservative).
2. Deploy backend and agent together (strict profile mirror).
3. Rollback: run `102_qa_signals_rollback.sql` and revert code; QA-disabled
   profiles and existing review/fix/merge flows are unchanged.
