# 01 — Requirements (fg-154)

## Problem

The project has planning templates, ticket creation, assessments and provider
routing, but no first-class intake workflow that turns a described idea into a
reviewed batch of tickets with dependencies, acceptance criteria, estimate/risk
and planning template. Building many ideas in parallel needs this to avoid
manual backlog creation becoming the bottleneck.

## Goals and non-goals

**Goals:** add a bounded proposal-generation API using configured provider
credentials, deterministic schema/dependency validation, editable draft
review, transactional/idempotent batch approval that creates tickets with
dependencies and templates, and a project intake UI with cost/provenance
visibility.

**Non-goals:** direct ticket creation or execution from model output, multi-turn
chat refinement (`00` D1), external importers/epics (`D2`), automatic
re-planning (`D3`), auto-approval/auto-execution (`D4`), custom domain schemas
(`D5`) or outcome calibration modeling (`D6`).

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | The project has a server-side model-call path using project/owner provider credentials, routing/privacy policy and usage accounting. | Intake needs a new model client/adapter. | `ProviderRegistryService`, `ProviderService`, `HarnessBudgetService`/`HarnessPrivacyService` and provider usage logs. | open |
| A2 | Existing ticket service/template application can create a batch safely inside one DB transaction with dependency mapping after ids exist. | Batch creation must be split/redesigned. | `TicketService.create`, `TicketPlanningService.applyTemplate`, `tickets.depends_on` and `ticket_planning` schema. | open |
| A3 | Proposal text/model output is untrusted and can be strictly validated against a bounded JSON schema before display/creation. | More sandboxing/parsing layers are required. | Existing structured review/assessment parsers and Joi/validation patterns. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Add `POST /api/v1/projects/:projectId/intake/proposals` (owner/project admin; project-scoped) accepting bounded idea text, constraints (`maxItems` 1..50 default 20, `defaultTemplate`, optional `baseBranch`, optional `budgetCapUsd`, optional model/credential allowed by project registry) and returning a proposal record with status/provenance; generation uses configured provider credentials, privacy/budget policy and bounded timeout; it never creates tickets directly. | Route/service tests: permissions, validation bounds, provider/privacy/budget rejection, failure status, audit/provenance and ticket-table unchanged. |
| FR2 | Parse the model response as strict structured JSON: bounded number of items, required title/description/acceptance criteria/priority/estimate/risk/rationale and dependency references; validate sizes, duplicate/self/missing dependencies and acyclic graph; malformed/overflow/provider failures fail closed with no partial proposal items and no secret leakage. | Generator tests with valid/malformed/excess/cyclic/oversized/duplicate/provider-error outputs; assert strict failure and no tickets; payload schemas bounded. |
| FR3 | Add draft review/edit/approve/reject APIs: fetch proposal with items; update draft items/constraints with validation/recalculation and expected revision; `approve` is idempotent and transactional, creates all tickets via existing ticket/template services, maps dependencies to created ids, stores `intake_proposal_id`/item metadata, rolls back all on any failure; `reject` records reason; approved/rejected drafts are immutable. | Service/route tests cover draft edit validation, stale revision conflict, atomic failure rollback, dependency mapping, duplicate approve idempotency, rejection and authorization. |
| FR4 | Add project intake UI: form for idea/constraints, generate state/error/budget display, editable proposal review table/cards showing items, dependencies, acceptance criteria, risk/estimate/template and validation issues; approve/reject confirmation; after approval link to created tickets/board; accessible loading/empty/error states and no secrets/raw prompts exposed. | Vitest view/API tests cover form validation, generate loading/error, render/edit/remove item, dependency display, approve/reject payloads, approval result/created ticket links and token-free UI; typecheck/build pass. |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Security/privacy: model output is untrusted data, never executed; strict schema/size caps and project-scoped authorization; provider credentials never reach browser/errors/logs; no repo code/secrets are sent beyond explicit bounded intake context; audit proposal/approval actions. | Authorization + injection/oversize/malformed tests; sentinel secret scans across responses/DB/logs; token-free UI; model context contains only allowed bounded fields. |
| NFR2 | Cost and resource bounds: one generation per request with bounded tokens/items/timeout/retries, optional budget cap enforcement, recorded provider/model/token/cost provenance and usage accounting; no unbounded parallel generations per project. | Budget/timeout/retry tests + usage row assertion; rejection when cap exceeded; concurrency/idempotency check. |
| NFR3 | Compatibility and quality: existing ticket/template/planning/dependency behaviors stay intact; proposal migration additive with rollback; full backend/frontend suites, lint, typecheck/build and planning checks pass. | Migration test/rollback, existing suites, full tests/build. |

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | New project intake proposal/generate/draft/approve/reject routes + typed client; existing ticket/planning routes unchanged. | Route tests + API contract |
| Database/migrations | Additive proposal table (bounded draft JSON, provenance, revision, status, created/approved metadata) + rollback; ticket metadata link. | Migration/rollback tests |
| Frontend | New intake workspace route/view + components; links to project board/portfolio; reuse existing ticket APIs after approval. | Vitest + typecheck/build |
| Agent/harness | No agent runtime/tool permission changes; server-side generation only; existing planning/template contracts retained. | agent tests |
| Permissions/auth | Project owner/project admin create/edit/approve/reject; only visible project data; bounded read for viewers if product needs it. | Authorization tests |
| Background jobs/external calls | New bounded model request per proposal generation; usage/cost/audit records; no direct tools or ticket creation. | Service tests + stubs |
| Downstream tickets | Feeds `fg-153` portfolio intake status and feeds created tickets into `fg-45`/`fg-51`/`fg-156` autonomy flow. | 00 D1–D6 |
| Rollback | Disable route/UI and run additive migration rollback; created tickets remain normal tickets. | migration rollback |

## Out of scope

- Conversational refinement, imports/cross-project epics, automatic roadmap
  synchronization/replanning, auto-creation/execution of proposals, custom
  schemas and outcome calibration (`00` D1–D6).

## Dependencies

- Depends on: `fg-38` (budgets/routing), `fg-42` (privacy/redaction), `fg-45`
  (ticket readiness/template gates), `fg-51` (traceability contract), `fg-52`
  (assessment/autonomy policy), `fg-153` (portfolio visibility).
- Blocks: low-friction creation of many reviewed project backlogs for parallel
  execution.
