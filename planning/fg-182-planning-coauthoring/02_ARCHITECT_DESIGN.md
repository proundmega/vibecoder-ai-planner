# 02 — Design (fg-182)

> **Owns:** current-state audit, chosen design, data model, contracts, failure
> modes, security, risks and rollout.
> **Not here:** requirements (`01`), verification matrix (`03`), file
> operations (`04`), status/deferrals (`00`).

## Current state (the only infrastructure audit)

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Backend route/controller/service | Yes | `backend/src/api/intake.js`, `backend/src/services/ProjectIntakeService.js`, `backend/src/services/IntakeModelClient.js` | Intake proposals support one-shot generation/edit/approve/reject only; no refinement turns, critique, apply/discard or refinement audit. |
| Backend planning service/routes | Yes | `backend/src/services/TicketPlanningService.js`, `backend/src/services/TemplateService.js`, `backend/src/api/v1/index.js` | Planning files are versioned and template-validated, but no AI draft preview/generate/apply flow. |
| Provider/privacy/budget plumbing | Yes | `IntakeModelClient`, `HarnessPrivacyService`, `HarnessBudgetService`, `UsageLogger`, `harnessRedaction` | Reusable; planning drafts/refinements need the same bounded call and redaction path. |
| Database table/column | Partial | Migration 091 (`project_intake_proposals`, `project_intake_events`), 016 (`ticket_planning`) | No refinement turn/event tables or planning draft preview table. |
| Frontend API client | Yes | `frontend/src/api/intake.ts`, `frontend/src/api/ticketPlanning.ts` | No refinement or planning-draft clients/types. |
| Frontend view/component/route | Yes | `frontend/src/views/ProjectIntake.vue`, `frontend/src/components/IntakeDraftEditor.vue`, `frontend/src/views/TicketDetail.vue` | Intake has no refinement conversation; ticket planning editor has no AI draft preview/apply panel. |
| Agent code | No | `agent/` checked | No agent-side contract change; new routes are human-JWT only. |

**Key insight:** extend both existing layers (backend-first) and reuse the
existing provider/privacy/budget/redaction stack; no new provider client,
service or agent path is required.

## Design summary

### Roadmap refinement (fg-154 D1)

Refinement is a separate turn resource. `refineProposal` first reserves the
next turn inside a transaction: lock the proposal row, require `status=draft`
and matching `expectedRevision`, count existing turns, reject when a turn is
`generating` or the turn cap is reached, validate the redacted feedback and
build the bounded prompt before inserting a `generating` turn and a
`refinement_requested` event. The provider call runs outside the transaction
through the existing `IntakeModelClient` resolution/generate path, guarded by
privacy policy, kill switch, budget cap, prompt/token limits and usage logging
(stage `intake_refinement`). Model output must be strict JSON with `summary`,
`critique` (`summary`, bounded `issues`) and a complete valid `items` array.
The service redacts all strings, revalidates items/DAG, computes a deterministic
server-side item diff, updates the turn to `proposed` (or `failed` with a fixed
safe code/message) and appends append-only audit events. The proposal itself is
never changed by `refineProposal`.

Applying is explicit: `applyRefinement` locks the proposal and refinement,
requires admin/owner, draft state, matching proposal revision and `proposed`
status, requires the refinement's base revision to equal the current revision,
revalidates items against current constraints, then atomically replaces draft
items, increments revision, marks the refinement applied and appends
`revision_applied`. `discardRefinement` marks a proposed turn discarded with an
audit event. Stale turns remain visible in history and reject apply.

### AI planning-document drafting (fg-45 D1)

`PlanningDraftService` resolves the ticket's project membership, target file
and template definition: built-in templates come from `TemplateService`;
project custom templates come from `project_templates.file_definitions` with
the same key/section semantics. The required-section set is always
`Assumptions` and `Failure modes and recovery`, unioned with the target file's
template `requiredSections` (for example `Change impact`, `Security
considerations`, `Dependencies`, `Verification matrix (canonical)`). The
latest `ticket_planning` row supplies base content/version/hash.

Generation builds a bounded untrusted-data prompt with all untrusted inputs
(redacted ticket fields, guidance and existing content) delimited, resolves the
configured provider model, enforces privacy, kill switch, budget and
prompt/token caps, calls `IntakeModelClient.generate` with bounded
max tokens/timeout/retry, logs usage with stage `planning_draft` and file key in
preview mode (the usage log/telemetry rows are recorded, but
`UsageLogger.log` skips its `ticket_planning` last-usage-column update), then
parses strict JSON `{"content":"..."}`. Content is redacted and validated:
length bounds, no template placeholders, all required section headings present
with non-empty, non-placeholder body. A bounded line-prefix/suffix diff is
computed server-side with its preview redacted (existing base content may
predate redaction) and the preview is stored in `ticket_planning_drafts` with
status `draft`. Generation never writes `ticket_planning`, never changes
`planning_status`, never calls readiness approval or ticket creation.

A human must explicitly get/apply or discard a draft. Apply locks the ticket
row (shared with manual saves so planning-file versions for a ticket/file are
serialized even when no planning row exists yet) and the draft, rechecks it is
`draft`, compares the current latest `ticket_planning` version with both
`expectedVersion` and the draft's `baseVersion` and verifies the base content
hash, revalidates stored content, then calls
`TicketPlanningService.upsertWithClient` inside the same transaction. That
helper locks the ticket row, inserts the next version with `RETURNING version`
and raises a conflict if the insert is a no-op instead of reporting success.
Apply marks the draft applied with the new file version and commits. Readiness
refresh runs after commit (best-effort logged warning if it fails after the
committed file write). Replaying apply on an applied draft returns the stored
result without writing another version. Discard only changes draft status.

`PLANNING_DRAFT_ENABLED` defaults to disabled (opt-in) and only explicit
true/1/yes/on enables generation/apply; false, unset or invalid values fail
closed with a safe 409. An unconfigured provider, privacy denial, kill switch,
exhausted/exceeded budget or provider failure all fail closed with fixed safe
errors and no planning writes.

### Configuration

| Variable | Default | Bounds / behavior |
|---|---|---|
| `PLANNING_DRAFT_ENABLED` | `false` (off) | Opt-in: only explicit true/1/yes/on enables drafting; false, unset or unrecognized values disable generation/apply (`PLANNING_DRAFT_DISABLED`); invalid values also reported by startup env validation. |
| `INTAKE_REFINE_MAX_TURNS` | `5` | Integer 1–10; total refinement turns allowed per proposal (including failed turns). |
| `INTAKE_REFINE_MAX_OUTPUT_TOKENS` | `4096` | Integer 128–8192; capped by model and hard 8192. |
| `INTAKE_REFINE_MAX_PROMPT_CHARS` | `60000` | Integer 1000–120000; oversized prompt rejects before consuming a turn. |
| `INTAKE_REFINE_STALE_GENERATING_SECONDS` | `300` | Integer 30–3600; a `generating` refinement older than this is marked failed (`INTAKE_REFINEMENT_TIMEOUT`) with an audit event and recoverable on the next refine request. |
| `PLANNING_DRAFT_MAX_OUTPUT_TOKENS` | `4096` | Integer 128–8192; capped by model and hard 8192. |
| `PLANNING_DRAFT_MAX_CONTENT_CHARS` | `20000` | Integer 500–50000; stored output must fit. |
| `PLANNING_DRAFT_MAX_PROMPT_CHARS` | `60000` | Integer 1000–120000; oversized prompt rejects before provider call. |

All are documented in `.env.example`; no provider/API keys are added.

## Data model & migrations

Migration `108_planning_coauthoring.sql` (registered after 098 in
`backend/src/migrations/apply.js`, with `108_planning_coauthoring_rollback.sql`):

- `project_intake_refinements`: UUID primary key, foreign keys to proposal,
  project and users; `turn_number` unique per proposal, `base_revision`,
  bounded feedback, status (`generating`, `proposed`, `applied`, `discarded`,
  `failed`), bounded critique/proposed_items/diff/metadata JSONB, provider/model,
  failure code/message, created/applied/discarded actors/timestamps and applied
  revision. Indexes on `(proposal_id, turn_number DESC)` and
  `(project_id, created_at DESC)`.
- `project_intake_refinement_events`: append-only audit table with event types
  `refinement_requested`, `refinement_suggested`, `refinement_failed`,
  `revision_applied`, `revision_discarded`, metadata JSONB and the same
  append-only trigger pattern as migration 091.
- `ticket_planning_drafts`: UUID primary key, foreign keys to ticket/project/
  users; file/template keys, base version/hash, bounded content, diff JSONB,
  status (`draft`, `applied`, `discarded`), provider/model/metadata, created/
  applied/discarded fields and applied file version. Indexes by ticket/created,
  project/created and ticket/file/created.

No existing table or row is altered; no backfill is needed.

## API contract

| Method | Path | Auth | Request | Response | Errors |
|---|---|---|---|---|---|
| POST | `/api/v1/projects/:projectId/intake/proposals/:proposalId/refine` | JWT human, project admin/owner | `{ expectedRevision, feedback (1–4000) }` | 201 `{ success, data: refinement }` (status `proposed` or `failed`) | 400 invalid, 403 forbidden, 404 proposal, 409 stale/non-draft/limit/in-progress |
| GET | `/api/v1/projects/:projectId/intake/proposals/:proposalId/refinements?limit=` | JWT human, project member | limit 1–50 default 20 | 200 chronological refinement turns | 400, 403, 404 |
| POST | `/api/v1/projects/:projectId/intake/proposals/:proposalId/refinements/:refinementId/apply` | JWT human, project admin/owner | `{ expectedRevision }` | 200 `{ success, data: { proposal, refinement } }` | 400, 403, 404, 409 stale/refinement/not-draft |
| POST | `/api/v1/projects/:projectId/intake/proposals/:proposalId/refinements/:refinementId/discard` | JWT human, project admin/owner | none | 200 discarded refinement | 403, 404, 409 not applicable |
| POST | `/api/v1/tickets/:ticketId/planning/drafts` | JWT human, project member | `{ fileKey, templateName?, guidance? (≤4000) }` | 201 `{ success, data: draft }` preview only | 400, 403, 404, 409 disabled/policy/budget, 502 invalid/provider, 504 timeout |
| GET | `/api/v1/tickets/:ticketId/planning/drafts/:draftId` | JWT human, project member | none | 200 draft preview | 400, 403, 404 |
| POST | `/api/v1/tickets/:ticketId/planning/drafts/:draftId/apply` | JWT human, project member | `{ expectedVersion }` | 200 `{ success, data: { draft, file } }` | 400, 403, 404, 409 stale/disabled/not-applicable |
| POST | `/api/v1/tickets/:ticketId/planning/drafts/:draftId/discard` | JWT human, project member | none | 200 discarded draft | 400, 403, 404, 409 applied |

The planning draft router is mounted before the generic
`/tickets/:ticketId/planning/:fileKey` routes so `GET .../drafts/:draftId` is
not captured as a planning file key.

## Data flow

Roadmap refinement: `POST refine` -> admin/stale/turn checks + turn reservation
-> `IntakeModelClient.resolve/generate` (privacy/budget/kill-switch/token caps)
-> strict schema/redaction/diff -> update turn/audit/usage -> response preview;
`POST apply` -> admin/revision/base-revision/status checks -> validate items ->
transaction (proposal items/revision + refinement applied + audit) -> response.

Planning draft: `POST drafts` -> member check -> resolve template file/sections
-> latest planning file base -> `IntakeModelClient.resolve/generate` -> strict
JSON/redaction/section/length checks + diff -> insert preview row (no planning
write) -> response; `POST apply` -> member check -> transaction (lock draft,
stale version/hash checks, content revalidation, `upsertWithClient` new
planning version, draft applied) -> readiness refresh -> response.

## Performance

- Expected load: user-initiated low-frequency admin/editor actions; each request
  performs at most one bounded provider call (one retry on transient failure).
- Query/index risks: new tables index proposal/ticket history paths; list
  bounds are 20 default / 50 max; refinement turn counter query is scoped by
  proposal index.
- Pagination: bounded recent lists only; no unbounded scans.

## Failure modes and recovery

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| Provider unavailable/unconfigured | No active verified model or fetch failure | 409 `PLANNING_MODEL_UNAVAILABLE` / failed refinement code; 502/504 safe errors for drafts | Provider error mapping tests; drafting disabled/ unconfigured tests | Configure project provider/model or disable drafting; retry after provider recovery |
| Privacy/kill-switch/budget denial | Project privacy policy, harness kill switch, exhausted/over cap | 409/`failed` codes `PLANNING_PRIVACY_DENIED`, `PLANNING_KILL_SWITCH`, budget codes; refinement failed turn code | Policy failure tests for both features | Adjust policy/cap or provider; failed turns are retained for audit |
| Malformed/hostile model output | Non-JSON, extra fields, missing required section, placeholders, oversized content, invalid items | Strict parser returns `PLANNING_DRAFT_INVALID_OUTPUT` / `INTAKE_REFINE_INVALID_OUTPUT` or specific item code | Multi-case schema/output tests; no partial writes | Retry with clearer guidance/feedback; inspect failed turn/draft error |
| Secret/PII exposure | Secret pasted in feedback/guidance/content or echoed by model | Redaction tests with sentinel tokens across responses, rows and audit events; provider error bodies replaced with fixed messages | Prompt labels untrusted data; redaction applied to inputs/outputs; no raw provider bodies | Rotate any leaked credential if a user pasted it externally; audit events hold only metadata |
| Stale proposal/file race | Manual edit after refinement/draft generated or concurrent apply/save | Revision/hash/expectedVersion mismatch or insert conflict -> 409 `INTAKE_REVISION_CONFLICT`/`INTAKE_REFINEMENT_STALE`/`PLANNING_DRAFT_STALE`/`PLANNING_VERSION_CONFLICT` | Ticket-row lock shared by apply and manual save, draft lock, no-op insert conflict, real-PG concurrency test; apply replay idempotent | Reload and request a fresh refinement/draft |
| Mid-apply write failure | `upsertWithClient`/DB error during draft apply | Error propagates, transaction rolls back, draft remains `draft` | Rollback test asserts draft status and no readiness refresh | Retry apply or regenerate draft after inspecting DB/logs |
| Draft route shadowed by planning `:fileKey` | Express route ordering regression | Route test calls `/planning/drafts` through app and asserts draft service invocation | Router mounted before generic planning routes; route tests | Fix mount order; generic planning routes unchanged |
| Turn cap abuse / concurrent refinement | Repeated requests or slow provider | 409 `INTAKE_REFINEMENT_LIMIT` / `INTAKE_REFINEMENT_IN_PROGRESS` | Cap/in-progress tests; turn reservation unique constraint; stale `generating` turns older than `INTAKE_REFINE_STALE_GENERATING_SECONDS` are failed and recovered on the next request | Wait for in-progress turn or create a new proposal |

## Security considerations

- **Authentication:** new routes use `verifyToken` (human JWT) only; agent
  credentials cannot call them.
- **Authorization / permissions:** refinement requires project admin/owner via
  `ProjectIntakeService.assertProjectAdmin`; planning draft preview/apply/
  discard require ticket existence and project membership via
  `ProjectAccessService.assertProjectMember`; current user ID is derived from
  the JWT, never request body.
- **Project / tenant scoping:** every proposal/refinement query is scoped by
  `project_id`; every draft query is scoped by `ticket_id` and `project_id`;
  ticket template custom lookup is scoped by project and template name.
- **Secrets:** provider credentials stay server-side in `IntakeModelClient`;
  every untrusted model input (intake/refinement idea, current items, feedback,
  ticket fields, guidance, existing planning content and diff-preview base
  lines) is redacted and delimited as untrusted data; no API keys or
  credentials are accepted in request bodies or returned. Failure messages use
  safe fixed mappings instead of raw provider bodies.
- **Audit:** refinement events are append-only with redacted metadata;
  planning draft rows store redacted bounded content/diff, status transitions
  and actors; existing `usage_logs` record tokens/cost/stage (`intake_refinement`
  and `planning_draft`); planning-draft preview usage skips the
  `ticket_planning` last-usage-column update so generation never writes
  `ticket_planning`.
- **Rate/size limits:** one turn at a time per proposal, turn caps, bounded
  feedback/guidance/file keys/items/strings, bounded prompt/content/output
  tokens, existing provider timeout/one retry and response byte cap.
- **Input validation:** Joi route schemas plus service revalidation for every
  field; strict model JSON schemas reject unknown fields, wrong types,
  oversized arrays/strings, invalid dependencies/cycles and placeholders.
- **Data exposure:** responses never include raw prompts, provider request/
  response bodies or credentials; logs contain fixed safe messages; UI renders
  only validated/redacted fields and never auto-applies drafts.

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| User pastes a secret in feedback/guidance/model output | Secret may be sent to configured provider before redaction if input is redacted before prompt; stored fields redacted | Inputs are redacted before prompt/storage; model output redacted before validation; fixed provider error mapping and sentinel tests. |
| Required sections present but meaningless | Structural gate passes low-quality prose | Reviewer/human judges content; drafts are previews and readiness/plan approval still requires human review. |
| File changed without version change or same version content drift | Unsafe overwrite | Apply checks base version and SHA-256 content hash; stale conflict test. |
| Custom template missing `requiredSections` | Draft still needs assumptions/failure modes | `requiredSectionsFor` always adds `Assumptions` and `Failure modes and recovery`; custom test covers extra section. |
| Planning file absent when drafting/apply | Insert rather than update | `baseVersion` null maps to `expectedVersion=0`; latest query returns empty; apply tests. |
| Replayed apply request | Duplicate file version | Applied draft replay returns stored result without calling `upsertWithClient`; test. |
| Disabled flag with existing drafts | Apply blocked unexpectedly | Documented fail-closed; manual planning save remains available; `PLANNING_DRAFT_ENABLED` documented in `.env.example`. |

## Review focus

| Area | Why it is risky | Reviewer check |
|---|---|---|
| Refinement apply atomicity/stale checks | Could overwrite manual edits or bypass draft approval | `backend/src/__tests__/projectIntakeRefinementService.test.js` apply/stale cases; `ProjectIntakeService.applyRefinement` |
| Draft generation never writes planning | Core fg-45 safety rule | `backend/src/__tests__/planningDraftService.test.js` first test planning-write assertions; `PlanningDraftService.generateDraft` |
| Draft apply transaction/idempotency | Partial writes or double versions | apply/rollback/replay tests; `PlanningDraftService.applyDraft` |
| Router mount ordering | `/planning/drafts` shadowed by `:fileKey` | `backend/src/__tests__/planningDraftRoutes.test.js` route assertions |
| Redaction/provider error leakage | Secrets in response/DB/audit | sentinel tests in both service suites and route error tests |
| Frontend explicit apply only | No auto-save/auto-approve regressions | `intakeRefinementPanel.test.ts`, `planningDraftPanel.test.ts`, `ticketDetail.test.js` |
| Migration 108/rollback | Real DB contract drift | `planningCoauthoringMigration.test.js`; real-PG apply/rollback recorded in `03` |

## Rollout

1. Deploy backend + migration 108 with `PLANNING_DRAFT_ENABLED` default false
   (opt-in); existing intake/planning flows continue to work, and disabled or
   unconfigured projects fail closed with safe errors. Enable explicitly per
   environment only after configuring a project provider/model and policy.
2. Deploy frontend using regenerated OpenAPI client; panels are additive inside
   existing ProjectIntake and TicketDetail planning editor.
3. Rollback: revert code + run migration 108 rollback; existing proposals,
   tickets and planning versions remain untouched; new refinement/draft rows
   are dropped.
