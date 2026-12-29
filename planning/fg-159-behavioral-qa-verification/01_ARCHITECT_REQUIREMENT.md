# 01 — Requirements (fg-159)

## Problem

Verification runs tests, lint and typecheck; the reviewer reads the diff. Neither
proves that the changed app boots or that the changed behavior works when
exercised as a user would. On bug fixes there is no before/after reproduction on
the base branch vs the PR, and failures can reach human approval with only unit
test evidence.

## Goals and non-goals

**Goals:** add an opt-in project QA config, an idempotent QA verification job per
PR head SHA, a sandboxed agent QA pass that boots/exercises the changed software
(HTTP/CLI/configured E2E, base-vs-PR for bug fixes), and a structured
`PASS`/`FAIL`/`PARTIAL`/`ERROR` report with evidence, feedback and UI visibility.

**Non-goals:** built-in browser/VNC/screenshot tooling or visual baselines (D1/D2),
QA trend dashboards/flaky quarantine (D3), autonomous merging/approval, or
replacing code review/tests/CI.

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence | State |
|---|---|---|---|---|
| A1 | Active repo profiles carry image, setup, verify, services, env and timeouts; the agent deserializes them with strict Jackson (`@JsonIgnoreProperties(ignoreUnknown = false)`), so backend and agent must both accept the optional `qa` block. | Profiles with `qa` fail agent fetch/deserialization; QA cannot run until both models are updated. | `RepoProfileService`, `RepoProfileSource`, `agent/src/main/java/com/vibecode/agent/harness/RepoProfile.java`, `SandboxConfig.withRepoProfile`, fg-39. | open |
| A2 | Reviewer runtimes can process an additional read-only QA job type in a disposable sandbox without adding a closed runtime role or write credentials. | New role/deployment/pool path is required. | `AgentConfig` roles, `ReviewWorker`, `MergeSmokeProcessor`, `OpenCodeConfigWriter`. | open |
| A3 | Existing review comment/fix handoff and gate services can consume a QA verdict without a new merge/approval actor or policy path. | New policy/merge plumbing would expand risk and scope. | `api/review.js`, `FixDispatchService`, `ReviewGateService`, `MergeQueueService`. | open |
| A4 | The sandbox can check out the PR head and, when available, the base ref for bug-fix reproduction; unavailable base E2E data yields `PARTIAL` with a reason, never a fabricated result. | Bug-fix before/after reproduction must be dropped or redesigned. | `WorkspaceManager`, sandbox git clone, repo profile base branch. | open |

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | Extend the repo profile with an optional bounded `qa` block: `enabled` (default false), `required` (default false), `exercise` (0–10 repo commands), `timeout_minutes` (1–60, default 20); mirror and validate it in both backend schema and the agent's strict `RepoProfile` (including unknown-field rejection); reuse profile image/setup/services/env; validate, persist and edit it in the profile editor; absent/disabled profiles behave unchanged. | Backend schema/validator/service tests, profile-editor tests and `RepoProfileTest` cover defaults, bounds, invalid input, strict agent deserialization/unknown-field rejection, persistence and disabled compatibility. |
| FR2 | Persist and manage QA jobs per ticket/head SHA: additive `qa_verifications` table (including `claimed_by_runtime BIGINT REFERENCES agent_runtimes(id)`, matching existing runtime claim columns), enqueue when an enabled profile's ticket PR head enters review/changes, idempotent per SHA with stale-SHA supersede/cancel, agent claim/heartbeat/complete/fail routes with reviewer grant and lease expiry, human read/latest/rerun routes with project/permission scoping, and bounded audit events. | Service/route/migration/real-PG tests cover enqueue/idempotency/supersede/cancel, runtime FK/type, lease expiry/reclaim, stale/foreign access denial, rerun and rollback. |
| FR3 | Run a sandboxed QA pass on the exact PR head: clone in a disposable read-only workspace, run profile setup/services and configured exercise/E2E/boot flows, exercise changed behavior via HTTP/CLI, reproduce bug-fix defects on the base ref before verifying the PR head, collect bounded redacted evidence, and return a strict structured verdict/report; no edits, commits, pushes or git write credentials. | Agent processor/prompt/parser tests cover setup/exercise, HTTP/CLI evidence, bug base-vs-PR, missing-base partial, read-only tool policy, timeouts and malformed output. |
| FR4 | Store and surface the QA report (`PASS`/`FAIL`/`PARTIAL`/`ERROR` with covered behavior, evidence, edge cases, limitations): publish a bounded redacted report on the PR, expose status/verdict/evidence and authorized rerun in the UI, hand `FAIL`/`PARTIAL` to the existing fix loop when configured, and make required-QA pass affect existing approval/merge eligibility without QA ever approving/merging/deploying. | Backend/agent/frontend tests cover verdict persistence, report publishing/redaction, fix handoff, gating hook and UI states/rerun; tests prove QA cannot approve/merge/push. |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Security/privacy/sandbox: use the existing sandbox isolation, network/egress policy and secret redaction; never expose git write credentials or host paths; treat repo/PR/app output as untrusted; bound report/evidence/prompt sizes and redact secrets/PII; track QA model usage/budgets under existing harness accounting. | Security/redaction/sentinel/tool-policy/budget tests and existing sandbox/privacy regressions pass; no secrets or untrusted payloads leak in logs/comments/UI. |
| NFR2 | Compatibility/operability: QA disabled by default and no-op when absent/disabled; additive migration with rollback; existing review/fix/merge/autonomy/queue contracts unchanged; idempotent per SHA, bounded time/payloads, fail closed to `ERROR`/`PARTIAL`; OpenAPI/client/validator/contract/tests updated and full suites pass. | Migration rollback, disabled-path regression, contract/typecheck and full verification matrix pass; repeated/concurrent jobs produce one result per SHA. |

## In scope

- Profile `qa` config + editor; QA job table/routes/lifecycle; sandboxed agent QA
  pass with evidence and base-vs-PR bug reproduction; PR report; UI panel/rerun;
  optional fix-loop handoff and required-pass hook into existing gates.

## Change impact

| Area | Impact | Evidence / owner |
|---|---|---|
| API routes/contracts | New ticket QA read/rerun and harness QA claim/heartbeat/complete/fail routes; OpenAPI/client/validator updated. | route/contract tests |
| Database/migrations | Additive `qa_verifications` table/indexes + rollback. | migration tests |
| Frontend | QA status/verdict/evidence panel + rerun control; profile editor QA fields; API client/types. | frontend tests/typecheck |
| Agent/harness | QA job processor/prompt/parser, strict `RepoProfile` QA model, read-only sandbox QA mode, report upload, PR comment publish. | agent tests |
| Permissions/auth | Reviewer-grant agent QA routes scoped to runtime/ticket; human QA read/rerun uses ticket/project permissions. | auth tests |
| Background jobs/external calls | QA enqueue/lifecycle + agent poll; provider model calls and git provider report publish use existing paths. | service tests |
| Downstream tickets | Consumed by review/fix (`fg-32`), merge/autonomy gates (`fg-36`/`fg-139`) and traceability evidence (`fg-51`); preserves `fg-31` review path. | `00` D1–D3 |
| Rollback | Disable QA profiles/remove routes/processor and run migration rollback; existing review/test/merge paths remain default. | migration rollback |

## Out of scope

- Built-in browser/VNC/screenshot tooling, visual regression baselines, QA
  analytics dashboards and flaky quarantine (`00` D1–D3).

## Dependencies

- Depends on: `fg-31`, `fg-32`, `fg-34`, `fg-36`, `fg-39`, `fg-41`, `fg-42`, `fg-51`.
- Blocks: none required; provides optional evidence to review/approval/merge gates.
