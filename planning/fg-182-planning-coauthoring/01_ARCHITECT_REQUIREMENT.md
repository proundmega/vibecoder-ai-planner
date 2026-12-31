# 01 — Requirements (fg-182)

> **Owns:** problem, goals, numbered requirements, assumptions, change impact.
> **Not here:** design (`02`), verification matrix (`03`), file operations
> (`04`), deferred table (`00`).

## Problem

Roadmap proposals from fg-154 are one-shot drafts. A user can edit items by
hand, but cannot give bounded feedback to get a critique and revised roadmap
with revision history, and there is no explicit way to apply a suggested
revision. Separately, ticket planning files from fg-45 templates are authored
manually; the planning templates require assumptions, change impact, failure
modes and security sections, but there is no AI-assisted way to draft a bounded
preview with those sections and explicitly save it. Both gaps push users toward
unbounded external chat tools and manual copy/paste, risking secret leakage,
schema drift, accidental overwrite and bypass of draft-only/human-approval
rules.

## Goals

1. Add a bounded multi-turn roadmap refinement loop over existing intake
   proposals: human feedback, model critique, revised proposal items, server
   diff, revision/turn history and append-only audit, with explicit apply or
   discard and no automatic proposal mutation or ticket creation.
2. Add bounded AI-assisted planning-document drafting for a ticket/file using
   existing planning templates and provider plumbing: preview/diff, required
   assumptions and failure-modes sections, strict validation, redaction and an
   explicit transactional apply action, with drafting disabled/unconfigured
   behavior failing closed.
3. Reuse existing configured provider, privacy, budget, usage and redaction
   plumbing; add no new external service or provider integration; keep default
   behavior of existing intake/planning routes unchanged.

## Non-goals

- Automatic ticket creation, auto-approval, auto-merge, auto-execution or
  plan approval from generated content (`00` D1–D5; fg-154 D4 stays excluded).
- Cross-project imports/epics, automatic roadmap synchronization, custom
  decomposition schemas or outcome calibration (remain in fg-154 register).
- Multi-file bulk draft generation, streaming UX, draft retention jobs or
  planning-template authoring (`00` D1–D5).
- Agent-credential access to the new co-authoring endpoints; these are human
  operator actions.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | `IntakeModelClient` is provider-neutral enough to reuse for planning drafts and refinement, with server-side credential decryption, bounded response reading, one retry and timeout caps. | A second client would be needed and could diverge on security bounds. | `IntakeModelClient` implementation; `projectIntakeService.test.js` existing client tests; new mocked-provider tests. |
| A2 | `ticket_planning` latest version plus content hash is a sufficient optimistic-concurrency token for explicit draft apply when the ticket row is locked in the same transaction as the version read/write. | Concurrent edits could be overwritten or rejected incorrectly. | Migration 016 unique versions; ticket-row lock in `PlanningDraftService.applyDraft` and `TicketPlanningService.upsertWithClient`; optimistic + real-PG concurrency tests. |
| A3 | `TemplateService` built-in and custom template definitions expose the file keys and `requiredSections` needed to validate generated drafts. | Draft validation would have to infer sections from file names only. | `TemplateService` definitions; custom-template resolution test. |
| A4 | Existing privacy/budget/kill-switch/usage services are the authoritative provider guardrails for co-authoring calls. | New provider calls could bypass project policy or cost accounting. | `HarnessPrivacyService`, `HarnessBudgetService`, `UsageLogger`; failure-mode tests. |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Add bounded roadmap refinement: `POST /api/v1/projects/:projectId/intake/proposals/:proposalId/refine` accepts `expectedRevision` and bounded feedback (1–4000 chars), requires project admin/owner and a draft proposal at that revision, respects configured provider/privacy/budget/kill-switch and turn/prompt/token/output caps, and produces a stored refinement turn with summary, structured critique, revised validated items, server diff and provenance. Refinement never mutates the proposal or creates tickets. | Service and route tests cover admin/member authorization, input/revision/stale/state conflicts, prompt/turn caps, in-progress guard, mocked provider success with critique/items/diff/audit/usage, and no proposal/ticket writes. |
| FR2 | Validate refinement model output with a strict bounded JSON schema (summary, critique summary/issues with allowed fields/severity/count/size limits, full item schema and dependency DAG), redact secrets/PII from feedback, summary, critique and items, and fail closed on malformed/excess/invalid/provider-error outputs by recording a failed turn with a safe code/message and no partial proposal/items or secret leakage. | Service tests cover malformed JSON, unknown fields, invalid severity, excessive issues, duplicate/self-dependency/oversized items, provider/privacy/budget/kill-switch failures, sentinel secret redaction across result/state/events, and env output cap. |
| FR3 | Add refinement history and explicit apply/discard: `GET .../refinements` returns bounded chronological turns for project members; `POST .../refinements/:refinementId/apply` requires project admin, expected revision and a proposed refinement whose base revision matches, atomically replaces draft items and bumps the proposal revision, marks the refinement applied and appends an audit event; `POST .../discard` marks a proposed refinement discarded; stale/non-draft/not-applicable cases conflict. | Service/route tests cover chronological listing, membership/not-found, apply success revision bump/audit/no tickets, stale base/manual edit conflict, non-proposed rejection, discard idempotency, and invalid inputs. |
| FR4 | Add bounded AI planning-document drafting: `POST /api/v1/tickets/:ticketId/planning/drafts` accepts bounded `fileKey`, optional `templateName`/`guidance`, requires human JWT and project membership, resolves the built-in or project custom template file, uses configured provider/privacy/budget/kill-switch with timeout/token/size caps, parses strict JSON `{content}`, redacts and validates required sections including `Assumptions` and `Failure modes and recovery` (plus template-required sections), computes a preview diff and stores a preview draft row. Drafting must not write `ticket_planning`, change `planning_status` or approve/execute anything; disabled flag or unconfigured provider fails closed with safe errors and no crash. | Service and route tests cover template/custom/inferred resolution, required-section and placeholder validation, output/content/prompt/token caps, redaction (including prompt inputs and diff preview), diff computation, disabled/invalid-flag/unconfigured/privacy/kill-switch/budget/provider failure codes, input validation, and assertions (including the real `UsageLogger`) that planning tables/readiness are untouched during generation. |
| FR5 | Add stored planning draft preview/apply/discard: `GET .../drafts/:draftId` returns a draft for project members; `POST .../drafts/:draftId/apply` requires expected version, verifies base version and content hash and stored content validation, calls `TicketPlanningService.upsertWithClient` transactionally to create the next planning file version, marks the draft applied with the new file version, refreshes readiness after commit and is idempotent on replay; `POST .../discard` marks an un-applied draft discarded. Applied drafts cannot be discarded; stale/mismatched/disabled cases conflict or fail closed. | Service/route/real-PG tests cover preview get/membership/not-found, explicit apply with `upsertWithClient` arguments and readiness refresh, ticket-row locking/no-op insert conflict, concurrent draft applies and manual-save races, stale version/hash mismatch, rollback on write failure, idempotent replay, discard and applied-rejection, and invalid expectedVersion. |
| FR6 | Surface co-authoring in the UI: the project intake screen includes a refinement panel to submit feedback, review critique/diff/provenance and history, and explicitly apply or discard a revision (disabled for non-draft/stale turns); the ticket planning editor includes a planning draft panel to request a draft with optional guidance, preview content/diff/provenance, and explicitly apply or discard it. Both expose loading, error and validation states without auto-saving or auto-approving. | Vitest tests cover both API clients, refinement panel request/display/apply/discard/errors/stale/non-draft behavior, planning draft panel generate/preview/apply/discard/error/local validation, ProjectIntake integration and TicketDetail integration; typecheck/lint/build pass. |
| NFR1 | Security/privacy: all new endpoints are human-JWT only and enforce project membership or project-admin/owner authorization; model inputs are delimited as untrusted data and redacted; outputs are schema-validated and redacted; provider credentials/keys, raw prompts and provider error bodies never appear in responses, stored audit metadata or UI; no external provider or cloud service is added. | Service/route/UI tests assert 403/401/404/409 mappings, no agent access, sentinel secrets absent from responses/state/events, fixed safe error messages, token-free UI, and disabled/unconfigured fail-closed behavior. |
| NFR2 | Cost and resource bounds: turn limits (`INTAKE_REFINE_MAX_TURNS`), in-progress guard, prompt/output/content limits, request timeout and at-most-one retry reuse, provider resolution, privacy and budget caps, kill switch and usage logging apply to every refinement and planning-draft call; no background jobs or unbounded lists are added. | Env-cap tests, turn-cap/in-progress/prompt-size tests, budget/token/kill-switch tests, usage logging assertions, bounded list limit tests. |
| NFR3 | Compatibility and operations: migration 108 is additive, registered after 109 and has a destructive-only-to-new-objects rollback verified on real PostgreSQL; existing intake and planning routes/UI behave unchanged when co-authoring is disabled/unconfigured; OpenAPI and generated frontend clients are regenerated; full backend/frontend suites, lint, typecheck, build, contract, planning checks and `git diff --check` pass. | Migration unit test and real-PG apply/rollback check; full verification record in `03`; generated API check; existing projectIntake/planning tests remain green. |

## In scope

- Backend migration 108, `ProjectIntakeService` refinement methods, new
  `PlanningDraftService`, validators/controllers/routes, mount ordering before
  generic planning file route, env validation and `.env.example` documentation.
- Frontend intake refinement API/panel/integration, planning draft API/panel
  and ticket-detail editor integration, generated OpenAPI client refresh.
- Tests, planning suite, index updates, deferred-register reconciliation.

## Out of scope

Summarise only; the authoritative list is `00` → Deferred register.

- Multi-file bulk drafting, streaming UX, retention jobs and template
  authoring — see `00` D1–D4.
- Outcome-cost calibration — see `00` D5.
- Auto-approval/auto-creation/auto-execution remains deliberately excluded.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | New intake refinement/list/apply/discard routes and planning draft generate/get/apply/discard routes; existing routes unchanged; OpenAPI spec and frontend generated services refreshed. | `backend/src/api/intake.js`, `backend/src/api/planningDrafts.js`, `frontend/src/api/generated/` |
| Database / migrations | Additive migration 108 creates `project_intake_refinements`, append-only `project_intake_refinement_events`, `ticket_planning_drafts`; registered after 109; rollback drops only those objects. | `backend/src/migrations/108_planning_coauthoring.sql` + rollback |
| Frontend | `ProjectIntake.vue` adds `IntakeRefinementPanel`; `TicketDetail.vue` planning editor adds `PlanningDraftPanel`; new typed API modules. | `frontend/src/components/IntakeRefinementPanel.vue`, `PlanningDraftPanel.vue`, `frontend/src/api/{intake,planningDraft}.ts` |
| Agent / harness | No agent code or runtime contract change; new routes are JWT-only and not callable by agent keys. | Route tests; no `agent/` changes |
| Permissions / auth | Refinement requires project admin/owner (and project membership); planning draft calls require human JWT plus project membership. | `ProjectIntakeService.assertProjectAdmin`, `PlanningDraftService.loadTicketForMember`, route tests |
| Background jobs / external calls | No new jobs; synchronous on-demand provider call reusing `IntakeModelClient`, privacy and budget services and `UsageLogger`; usage stages `intake_refinement` and `planning_draft`. | Service tests with mocked provider/usage logger |
| Downstream tickets | Closes fg-154 D1 and fg-45 D1; other fg-154/fg-45 deferred items remain in their registers; new follow-ups in `00`. | fg-154/fg-45 deferred registers; `00` |
| Rollback | Revert commits and run migration 108 rollback; existing proposals, tickets, planning files and generated migration ledger remain intact. | `backend/src/migrations/108_planning_coauthoring_rollback.sql`; real-PG check |
