# 02 — Design (fg-154)
## Current state
- Projects have tickets (`TicketService.create`), planning templates
  (`TicketPlanningService.applyTemplate`), dependency arrays
  (`tickets.depends_on`) and readiness/assessment services, but no intake
  proposal workflow.
- Provider instances/models/credentials and usage accounting exist
  (`ProviderRegistryService`, `ProviderService`, `usage_logs`,
  `HarnessBudgetService`/`HarnessPrivacyService`), with privacy/local-only
  policy hooks. There is no bounded structured idea-to-backlog generator or
  proposal review/approval API.
- `AIAssistant.vue` is a general assistant surface; it is not a transactional
  batch ticket creator. `fg-153` will provide portfolio visibility for intake
  status and created work.

## Design
### Persistence
- Additive migration for `project_intake_proposals`:
  `id UUID`, `project_id`, `created_by`, `idea` (bounded text), `constraints
  JSONB`, `status` (`generating|draft|failed|approved|rejected`), `revision INT`,
  `provider`, `model`, `items JSONB` (bounded array; title/description/
  acceptanceCriteria/priority/estimate/risk/rationale/dependsOn indices),
  `generation_metadata JSONB` (prompt hash, tokens/cost/duration, failure code),
  `created_ticket_ids JSONB`, `approved_by/approved_at`, `rejected_by/at/reason`,
  timestamps. Rollback drops only this table. Ticket metadata can store
  `intake_proposal_id`/item index in existing metadata or `tickets` JSON? Prefer
  no ticket schema change unless needed; if needed additive column with rollback.
- Bounds: idea ≤10,000 chars, constraints whitelist, items ≤50 (default 20),
  each text field bounded, total serialized items bounded; only validated JSON
  is persisted; no raw provider response beyond bounded metadata.

### Service/API
- `ProjectIntakeService`:
  - `createProposal(projectId, actor, input)` authorizes owner/project_admin,
    validates constraints/budget, persists `generating`, calls a bounded
    `IntakeModelClient` through existing provider/privacy/budget path with a
    non-executable prompt (idea/constraints only; no repo secrets), parses
    strict JSON schema, validates required fields, counts, lengths, dependency
    graph acyclic/within range, duplicate titles, and cost cap; success → draft
    `items`+provenance; failure → failed proposal with safe error; no tickets.
  - `getProposal`, `updateDraft` (expected revision; revalidate schema/graph and
    budgets; bump revision), `approveProposal` (expected revision; idempotent
    key/replayed approved returns same mapping), `rejectProposal` (reason).
  - Approval opens one DB transaction, validates draft, creates tickets using
    existing ticket/template service (topological order), maps dependency indices
    to created ids, links proposal metadata, records audit; any failure rolls
    back all tickets/proposal state. Approved/rejected proposals immutable.
- Routes under `/api/v1/projects/:projectId/intake/proposals` plus
  `/intake/proposals/:proposalId` (or nested) with Joi validators, auth
  permission checks, bounded response, and OpenAPI docs. No agent role gains
  access unless a later explicit grant is added.
- Model client uses project/owner configured provider credentials only;
  handles timeout (bounded seconds), one retry max for transient failures,
  token/cost caps, usage logging and privacy/local-only policy denial; errors
  redact credentials and provider bodies.

### Frontend
- Add `frontend/src/api/intake.ts` typed wrappers and
  `frontend/src/views/ProjectIntake.vue`/components reachable from project
  detail/portfolio. Form: idea textarea, max items/template/base branch/budget
  selectors (bounded), generate button with loading/cancel state and safe error.
- Draft view: list/table of items with editable title/description/acceptance
  criteria/priority/estimate/risk/dependency selectors (using item indices),
  warnings for cycles/missing refs, revision display, save/approve/reject
  controls; after approve show created ticket links and updated state.
- Errors from 4xx/5xx keep the draft intact; no raw provider prompt/model
  response shown beyond structured items; all actions permission-gated.

## Failure modes and recovery
| Failure | Detection | Mitigation / test | Operator action |
|---|---|---|---|
| Model returns malformed/extra/oversized items | Strict JSON/schema/size validation | Fail proposal closed, no partial items; retry/shorten idea | Edit idea and regenerate |
| Dependency cycle/self/missing ref | DAG validator during generation/edit/approve | Reject with item-level error; no tickets created | Fix dependency selector |
| Provider timeout/cost cap/privacy deny | Bounded call/cap/policy check | Record failed proposal with safe code; usage/cost bounded | Adjust cap/model/policy |
| Mid-approval DB failure | Transaction error on ticket/template create | Roll back all tickets/proposal changes; idempotent replay safe | Retry approval after DB recovery |
| Draft edited concurrently | Expected revision mismatch | 409 conflict, reload latest; no silent overwrite | Refresh and re-approve |
| Model output attempts instruction/secret access | No tools/repo secrets in context; schema-only parse | Treat as data; sanitize/log; sentinel test | Inspect proposal provenance if needed |

## Security considerations
- Proposal generation is server-side with project/owner credentials and existing
  privacy/local-only policy; the browser never receives provider keys/tokens or
  raw prompts/errors. Input context is explicit bounded idea/constraints, not
  arbitrary repo files or secrets.
- Model output is untrusted: strict allowlisted JSON schema, bounded field/item
  sizes and counts, no HTML rendering without escaping, no dynamic execution or
  tool calls, and deterministic validation before ticket creation.
- Authorization uses project owner/project_admin (aligned with existing project
  management permissions); all proposal routes verify project membership.
  Approval is a human action; auto-approval/execution of generated tickets
  remains deferred (`00` D4) and policy-gated elsewhere.
- Audit proposal creation/generation/approval/rejection with actor, project,
  model/provider, token/cost, revision and created ticket ids. No secrets in
  audit; migration additive with rollback.

## Review focus
- Strict schema/size/DAG validation, atomic/idempotent ticket creation with
  template/dependency mapping, authorization and project visibility, privacy/
  prompt injection/no-secret boundaries, provider cost/cap/usage handling, UI
  edit/approve/error states.

## Rollout
Ship behind the normal project route with generation endpoints disabled unless
provider/privacy/budget config exists (returns safe configuration error). Test
with a disposable project/provider stub and real provider smoke with a small
idea/cap; verify proposal→edit→approve creates tickets with dependencies and no
tickets on failures. Rollback by reverting route/UI and running the additive
migration rollback; approved tickets remain standard tickets.
