# 03 — Implementation (fg-51)

> **Owns:** work order, per-file changes, verification matrix, results.
> **Not here:** design rationale (`02`), exact signatures (`04`), status (`00`).

## Plan

1. **Registry + mapping format** — parse `01` requirements; support manifest and
   annotations; reject duplicates/unknown IDs — verify:
   `cd backend && npm test -- "requirementTrace|traceabilityController"`.
2. **Evidence adapters** — JUnit XML, Jest/Vitest JSON, pytest JSON, CI and
   supervisor results; cap size/time — verify:
   `cd backend && npm test -- "requirementTrace|traceabilityController"`.
3. **Trace service + migration** — persist snapshots per SHA; idempotent
   recompute; gap-report and event endpoints with `run_id` — verify:
   `cd backend && npm test -- "requirementTrace|traceabilityController"`.
4. **Gate + waiver + audit** — `off|warn|enforce`; scoped waivers; events;
   project membership — verify:
   `cd backend && npm test -- "requirementTrace|traceabilityController"`.
5. **Reviewer/fixer/merge integration** — gap report in `fg-31` review context,
   fix request IDs in `fg-32`, stale-SHA check in `fg-36` — verify:
   `cd agent && mvn test`, `cd backend && npm test -- "requirementTrace|traceabilityController"`, and the
   contract/transition tests.
6. **UI + observability** — traceability panel on `TicketDetail`; counts +
   rows; event query by ticket and `run_id` — verify:
   `cd frontend && npm test -- traceability`.
7. **Docs + rollout** — flag documentation, pilot instructions and waiver
   runbook — verify: `node planning/check-planning.js`.

## Per-file changes

Indicative; exact signatures belong in `04` if one is written.

| File | Action | Change |
|---|---|---|
| `backend/src/services/RequirementTraceService.js` | CREATE | Registry, mapping, evidence adapters, status rules, gap report, event/run_id query |
| `backend/src/__tests__/requirementTraceService.test.js` | CREATE | Unit tests for every status rule, adapter, event and run_id query |
| `backend/src/controllers/traceability.js` | CREATE | Read/recompute/waive/revoke/events handlers |
| `backend/src/api/v1/tickets.js` | MODIFY | Mount traceability routes |
| `backend/src/services/PhaseService.js` | MODIFY | Call the trace gate before `review -> human_approval`; coordinate with `fg-36` merge transition |
| `backend/src/migrations/079_ticket_requirement_trace.sql` | CREATE | Trace + event tables, including `run_id` and its index |
| `backend/src/migrations/081_ticket_trace_events_no_ticket_fk.sql` | CREATE | Drop the events ticket FK so the audit insert does not wait on the caller's `FOR UPDATE` lock |
| `backend/src/migrations/NNN_ticket_requirement_trace_rollback.sql` | CREATE | Drop tables/indexes |
| `backend/src/migrations/apply.js` | MODIFY | Register the migration |
| `backend/src/middleware/permissions.js` | MODIFY | Add `TICKET_TRACEABILITY_WAIVE` |
| `agent/src/main/java/com/vibecode/agent/service/ReviewProcessor.java` | MODIFY | Fetch the latest gap report and inject it into the review prompt (`fg-31`) |
| `agent/src/main/java/com/vibecode/agent/service/ApiService.java` | MODIFY | `getTraceability` read call |
| `agent/src/main/java/com/vibecode/agent/harness/FixWorker.java` | MODIFY | Map the queue `requirement_ids` into the fix claim (`fg-32`) |
| `agent/src/main/java/com/vibecode/agent/harness/FixTicketProcessor.java` | MODIFY | Carry requirement IDs into the fix context |
| `agent/src/main/java/com/vibecode/agent/harness/PromptBuilder.java` | MODIFY | Render missing/partial requirement IDs in the fix prompt |
| `agent/src/test/java/com/vibecode/agent/service/ReviewContextTest.java` | CREATE | Review-context gap-report tests |
| `agent/src/test/java/com/vibecode/agent/harness/PromptBuilderTest.java` | MODIFY | Fix-prompt requirement-ID assertions |
| `backend/src/services/FixQueueService.js` | MODIFY | Join missing/partial requirement IDs for the reviewed SHA (`fg-32`) |
| `frontend/src/api/traceability.ts` | CREATE | Typed traceability client calls |
| `frontend/src/components/TraceabilityPanel.vue` | CREATE | Counts, requirement rows and computation events |
| `frontend/src/views/TicketDetail.vue` | MODIFY | Mount the traceability panel |
| `frontend/src/__tests__/traceability.test.js` | CREATE | Panel/counts/rows and event `run_id` display |
| `backend/src/__tests__/integration/traceGateLock.integration.test.js` | CREATE | Real-PG lock regression for warn/enforce and the durable event |
| `planning/03_ARCHITECT_IMPLEMENTATION.md` | MODIFY | Document the requirement-ID test naming convention |
| `planning/README.md` | MODIFY | Document the traceability gate |

## Dependencies

- `fg-31` owns the review + supervisor verification result this ticket consumes.
- `fg-32` owns fix requests and consumes the gap report; the per-file plan
  updates `ReviewProcessor` with it.
- `fg-36` owns the merge lifecycle and consumes the latest snapshot, including
  the stale-SHA check; the per-file plan updates `PhaseService` and
  `HarnessTicketProcessor` with it.
- `fg-45` owns requirement IDs, acceptance and the risk sections.
- `fg-48` owns planning-document consistency; this ticket owns runtime evidence.
- `fg-41` consumes the events.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Backend unit | `backend/src/__tests__/requirementTraceService.test.js` | `FR1 rejects duplicate/missing-acceptance requirement; clean registry passes` | `cd backend && npm test -- "requirementTrace|traceabilityController"` |
| FR2 | Backend unit | `backend/src/__tests__/requirementTraceService.test.js` | `FR2 manifest and annotation mappings resolve; unmapped requirement is missing` | `cd backend && npm test -- "requirementTrace|traceabilityController"` |
| FR3 | Backend unit | `backend/src/__tests__/requirementTraceService.test.js` | `FR3 JUnit/Jest/Vitest/pytest fixtures map tests; failing/absent test is not verified` | `cd backend && npm test -- "requirementTrace|traceabilityController"` |
| FR4 | Backend unit | `backend/src/__tests__/requirementTraceService.test.js` | `FR4 passing verification marks verified; failed/timed-out marks partial/missing` | `cd backend && npm test -- "requirementTrace|traceabilityController"` |
| FR5 | Backend unit | `backend/src/__tests__/requirementTraceService.test.js` | `FR5 same SHA is idempotent; new SHA replaces the snapshot` | `cd backend && npm test -- "requirementTrace|traceabilityController"` |
| FR6 | Backend unit | `backend/src/__tests__/requirementTraceService.test.js` | `FR6 counts equal rows; no composite score field` | `cd backend && npm test -- "requirementTrace|traceabilityController"` |
| FR7 | Backend unit + real PG | `backend/src/__tests__/requirementTraceService.test.js`; `backend/src/__tests__/phaseService.test.js`; `backend/src/__tests__/fixEscalationService.test.js`; `backend/src/__tests__/integration/traceGateLock.integration.test.js` | `FR7 enforce blocks missing/partial; warn records and allows; off skips; review -> human_approval blocks in enforce; escalation is gated; a blocked gate returns under a held ticket lock and keeps the event` | `cd backend && npm test -- "requirementTrace|phaseService|fixEscalationService"`; `cd backend && npm run test:integration -- traceGateLock` |
| FR8 | Backend unit + route | `backend/src/__tests__/requirementTraceService.test.js`; `backend/src/__tests__/traceabilityWaiveRoute.test.js` | `FR8 scoped waiver allows named ID; other gaps block; expiry/audit tested; route enforces TICKET_TRACEABILITY_WAIVE and rejects agents` | `cd backend && npm test -- "requirementTrace|traceabilityController|traceabilityWaiveRoute"` |
| FR9 | Agent + backend unit + integration | `agent/src/test/java/com/vibecode/agent/service/ReviewContextTest.java`; `agent/src/test/java/com/vibecode/agent/service/ReviewProcessorTest.java`; `agent/src/test/java/com/vibecode/agent/harness/PromptBuilderTest.java`; `agent/src/test/java/com/vibecode/agent/harness/FixWorkerTest.java`; `backend/src/__tests__/fixQueueService.test.js`; `backend/src/__tests__/integration/fixQueueRequirements.integration.test.js` | `FR9 review context contains gap rows; the fetched report reaches the prompt; fix requests list non-waived requirement IDs` | `cd agent && mvn test`; `cd backend && npm test -- fixQueueService`; `cd backend && npm run test:integration -- fixQueueRequirements` |
| FR10 | Backend + frontend | `backend/src/__tests__/requirementTraceService.test.js`; `frontend/src/__tests__/traceability.test.js` | `FR10 event carries run_id and is queryable by ticket and run_id; panel renders counts/rows` | `cd backend && npm test -- "requirementTrace|traceabilityController"`; `cd frontend && npm test -- traceability` |
| NFR1 | Backend unit | `backend/src/__tests__/requirementTraceService.test.js` | `NFR1 repeated runs are deterministic and offline` | `cd backend && npm test -- "requirementTrace|traceabilityController"` |
| NFR2 | Backend unit | `backend/src/__tests__/requirementTraceService.test.js` | `NFR2 secrets are absent from rows/events/logs` | `cd backend && npm test -- "requirementTrace|traceabilityController"` |
| NFR3 | Backend unit + route | `backend/src/__tests__/requirementTraceService.test.js`; `backend/src/__tests__/traceabilityRecomputeRoute.test.js` | `NFR3 agent path cannot mutate repo or approve; recompute writes only trace/event rows; an agent X-API-Key recompute is recorded as actor_type=agent` | `cd backend && npm test -- "requirementTrace|traceabilityController|traceabilityRecomputeRoute"` |
| NFR4 | Backend unit | `backend/src/__tests__/requirementTraceService.test.js` | `NFR4 oversized/malformed report records report_capped/parse failure` | `cd backend && npm test -- "requirementTrace|traceabilityController"` |
| NFR5 | Backend unit | `backend/src/__tests__/requirementTraceService.test.js` | `NFR5 grandfathered ticket is not blocked; enforce is explicit` | `cd backend && npm test -- "requirementTrace|traceabilityController"` |

## Verification commands

```bash
node planning/check-planning.js
cd backend && npm test -- traceability
cd backend && npm test -- phaseService
cd agent && mvn test
cd frontend && npm test -- traceability
```

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the slice 1 registry, adapters, snapshot and persistence tests. | — | — |
| 1 | independent reviewer | Slice 1: Bearer/sk redaction, SHA-bound verification evidence, malformed-report handling, server-side requirement provenance, oversized registry | Fixed in `d5e1fc9a`; regression tests added | pass (#490) |
| 2 | independent reviewer | Slice 1: migration 079's `agents` FK blocks the 057 clean cut | Fixed in `c70ba440`; regression assertion forbids `REFERENCES agents` | pass (#490) |
| 3 | independent reviewer | Slice 1: the recompute route had no reachable writer (agent key rejected); truncated reports without a `<testcase>` marker; stale docs/counts | Fixed in `ab31bc59`: `verifyTokenOrAgent`, agent-first actor classification, JUnit closed-suite check, regenerated client | pass (#490) |
| 4 | independent reviewer | Slice 2: escalation bypassed the gate; the enforced block lost its audit row on rollback; first-review `reviewed_sha` was null | Fixed in `ecd3bbde`: gate centralized in `applyTransition`, pool-written block event, completed-attempt SHA fallback | pass (#502) |
| 5 | independent reviewer | Slice 2: the durable event insert could hang on the ticket FK row lock held by the caller | Fixed in `6d87dfdf`: migration 081 drops the events ticket FK; real-PG `traceGateLock` regression | pass (#502) |
| 6 | independent reviewer | Slice 3: the agent could not read the report; actively waived rows still reached the fixer | Fixed in `f45a8a6a`: agent read route, `ReviewProcessorTest`, waiver-aware queue SQL + real-PG test | pass (#507) |
| 7 | independent reviewer | Closeout claimed the fg-36 merge gate without merge-side snapshot usage; review record omitted rounds 1–2 | Fixed in `59370841`: `MergeService.merge` re-reads and gates the snapshot; record now lists every blocking round | pass (#511) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-10 | slice 1 | 26/26 trace unit/controller/migration tests; full backend suite green | Slice 1 (FR1–FR6, FR10 backend, NFR1–NFR4): requirement registry, manifest/annotation mappings, Jest/Vitest/JUnit/pytest adapters, status rules, gap report, per-SHA snapshot persistence with `run_id` events, and the read/events/recompute routes plus migration 079. Gate, waivers, agent review context and the frontend panel remain. |
| 2026-12-10 | `d5e1fc9a` | 32/32 trace tests; 210 backend suites / 3016 tests; generated API check clean | Review fixes: Bearer/sk redaction, SHA-bound verification evidence (stale or SHA-less verification is not passing), malformed JUnit/Jest/pytest reports recorded as `report_parse_failed` and returned in the response, server-side requirements (caller text ignored), agents-only recompute unless explicitly allowed, empty/too-many registries rejected, and the latest-snapshot lookup keyed by the latest `computed` event. Frontend client regenerated. Migration 079's `agents` FK was removed in `c70ba440` so the clean cut can drop the table. |
| 2026-12-10 | `ab31bc59` | 38/38 trace tests; 211 backend suites / 3025 tests; generated API check clean | Blocking review fix: the recompute route uses `verifyTokenOrAgent`, so an agent `X-API-Key` reaches it; `actorFrom` prefers `req.agent` over the synthetic `req.user`, so the event records `actor_type='agent'`. A supertest covers agent key, human JWT rejection, the `TRACEABILITY_ALLOW_HUMAN_RECOMPUTE=true` break-glass path and missing credentials. Recompute OpenAPI gains a `sha`/`runId`/`manifest`/`annotations`/`reports`/`verification` requestBody and the client is regenerated. JUnit payloads with no `<testcase>` and no complete suite record `REPORT_PARSE_FAILED`; oversized-registry rejection is covered at the recompute layer; the break-glass flag is documented in `planning/README.md` and `02`. |
| 2026-12-10 | `37607b71` | 211 backend suites / 3037 tests; generated API check clean | Slice 2 (FR7, FR8, NFR5): `TRACEABILITY_GATE_MODE=off|warn|enforce` gate called from the `review -> human_approval` transition with the ticket `reviewed_sha`; `warn` records `gate_blocked` and allows, `enforce` throws `TRACEABILITY_GATE_BLOCKED`, and a missing snapshot is grandfathered. Scoped waivers use the new `TICKET_TRACEABILITY_WAIVE` permission, project membership, reason/expiry, `waived` effective status and audited waive/revoke events (migration 080). Agent review context and the frontend panel remain. |
| 2026-12-10 | `ba282e02` | 83/83 trace + phase tests; 211 backend suites / 3038 tests; generated API check clean | Slice 2 review hardening: `enforce` fails closed with `TRACEABILITY_GATE_BLOCKED` when the trace store is unavailable (`warn` stays advisory), and the waiver endpoint has a typed `requirementIds`/`reason`/`expiresAt` requestBody so the generated client can grant a waiver. `TRACEABILITY_GATE_MODE`, `TICKET_TRACEABILITY_WAIVE`, grandfathering and fail-closed behaviour are documented in `planning/README.md`. |
| 2026-12-10 | `ecd3bbde` | 212 backend suites / 3048 tests | Review fix: the gate is centralized in `PhaseService.applyTransition`, so `FixEscalationService` (round-cap and attempt-limit escalation) is gated too; `enforce` blocks the escalation transaction, `warn` records `gate_blocked`. `assertGate` writes the block event on the pool, so the enforced 409 keeps its audit row after the transition rolls back. A first review without `tickets.reviewed_sha` falls back to the latest completed review attempt SHA. Waiver update + audit event run in one transaction, `traceabilityWaiveRoute` covers the permission/agent checks, the `MergeError` JSDoc is reattached, and the stale permission count in `AGENTS.md` is removed. |
| 2026-12-10 | `6d87dfdf` | 212 backend suites / 3049 tests; real-PG gate lock test 3/3 | Review fix: the durable `gate_blocked` insert held a separate pool connection while the caller held `SELECT ... FOR UPDATE` on the ticket, so the events FK's KEY SHARE wait could hang the transition. Migration **081** drops only the events `ticket_id` FK (the column and indexes stay; tickets are soft-deleted and events are append-only). A real-PostgreSQL `traceGateLock.integration.test.js` holds the ticket lock, asserts `warn` returns and `enforce` rejects within 2s, and checks both leave the event. The review-attempt fallback now orders by `created_at DESC` to use the existing index; the escalation-retry and `trace_unavailable` behaviours are documented in `02`. |
| 2026-12-10 | `33166288` | agent `mvn test`; 212 backend suites / 3050 tests; 75 frontend files / 733 tests | Slice 3 (FR9, FR10 UI): `ReviewProcessor` fetches the latest report and puts counts/rows in the review prompt (escaped, untrusted block); the fix queue joins missing/partial `requirement_ids` for the reviewed SHA, `FixWorker`/`FixClaim`/`FixContext` carry them and `PromptBuilder` lists them in the fix prompt. `TraceabilityPanel` is mounted on `TicketDetail` with counts, per-requirement evidence rows and computation events (`run_id`), backed by a typed `api/traceability.ts`. Recompute remains the evidence producer's call; the panel reads the snapshot and events. |
| 2026-12-10 | `f45a8a6a` | agent `mvn test`; 212 backend suites / 3053 tests; 75 frontend files / 734 tests; real-PG fix-queue test 1/1 | Review fix: `GET /tickets/:id/traceability` accepts the agent `X-API-Key` (`verifyTokenOrAgent`), with supertests for agent and JWT reads and `ReviewProcessorTest` proving the fetched report reaches the prompt. The fix queue excludes actively waived requirements in SQL (mirrors `activeWaiver`; expired/no-reason rows still flow), with a real-PG row-level test. `mapRow` normalizes slice-1 string `verification_refs`; `clean`/`escapeUntrusted` escape the closing tag case-insensitively; the traceability fetch catches runtime failures too; the panel ignores a stale response for a previous ticket. Trailing whitespace removed and the Results count corrected to 733 at the slice commit. |
| 2026-12-11 | `4c8feced` | merged; 212 backend suites / 3053 tests; 75 frontend files / 734 tests; real-PG gate and fix-queue tests | fg-51 implementation: slices 1–3 merged in #490 (core/read API), #502 (gate + scoped waivers) and #507 (review context, fix-prompt IDs and the ticket panel). Gate defaults to `warn`; `enforce` blocks non-waived gaps and stale or unavailable evidence; waivers are permissioned and audited; the agent reads the report with its API key. |
| 2026-12-11 | `59370841` (merged in #511, `4c8b9f61`) | 212 backend suites / 3056 tests | Merge-side fg-36 integration: `MergeService.merge` re-reads the snapshot at the approved head. `enforce` blocks non-waived gaps, `warn` records, and a snapshot computed for a different head is rejected in `warn`/`enforce` (`off` disables the gate); a missing snapshot stays grandfathered. Tests cover the gate call, an enforced 409 before the provider call, and the stale-snapshot 409. |

Slice 3 scope note: the gate fires in the backend `review -> human_approval` transition (`PhaseService`) and again in `MergeService.merge`: the merge re-reads the snapshot at the approved head, applies `TRACEABILITY_GATE_MODE` to gaps (`enforce` blocks, `warn` records) and rejects a snapshot computed for a different head when the gate is enabled (`warn`/`enforce`); `off` disables the check. A missing snapshot stays grandfathered. The modern `ReviewPhaseReconciler` is not registered in `AgentApp`, so this slice does not add a second agent-side phase client. `ReviewProcessor` is the wired reviewer path in `AgentApp`.
