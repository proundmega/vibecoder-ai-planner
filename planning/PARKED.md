# Parked Ideas — Not Building

**Decision:** the items below are **parked / not building** for now. They are
documented so they can be resumed later if a real need appears.

- Parked items are **not** in `PENDING.txt`, have no planning suite, and are not
  part of the current delivery scope.
- Do not implement or promote a parked item without explicit user approval.
- **PROV-1** and **Pile 4** (all deferred-improvement sections of
  `FUTURE_IDEAS.txt`) are explicitly parked alongside the unselected
  OpenHands/spec-kit ideas below.
- Existing per-suite **Deferred registers** remain authoritative for follow-ups
  that already belong to a suite; this file does not duplicate them (linked
  below where relevant).

## 1. PROV-1 / Pile 4 — explicitly not building

| Ref | Item | Decision | Why parked | Resume trigger |
|---|---|---|---|---|
| PROV-1 | Provider types `azure`, `google`, `cohere` (real adapters or hiding the options) | **Not building** | Deployments are intentionally manual; current providers cover the workflow. | A real deployment/provider requirement appears. |
| Pile 4 | All deferred-improvement sections in `FUTURE_IDEAS.txt`: S3 planning files, CDN caching, log aggregation, distributed tracing, lockout email, log-file rotation, expanded Cypress E2E, Pact-style contract testing, planning diff viewer/PDF/AI generation/template marketplace, env-var docs/hot reload, cache analytics, request-timeout UI, milestone Gantt chart, agent-list redesign, and the other “already partially planned” notes | **Not building** | Nice-to-have infrastructure/UX polish; current single-instance/manual setup covers near-term needs. | Real scale, deployment, customer or UX pressure; first verify the item is still unpaid work. `FUTURE_IDEAS.txt` owns item details. |

## 2. Unselected OpenHands ideas — documented, not building

These came from the OpenHands SDK review. The selected pieces are already
planned/implemented (`fg-158` spec convergence/clarify, `fg-159` behavioral QA,
`fg-160` stuck patterns, `fg-161` evidence completion judge). The remainder is
parked here:

| Ref | Idea | Why parked | Resume when / constraints |
|---|---|---|---|
| OH-1 | Semantic context condensation (keep-first/recent + summary instead of prompt truncation) | Current `PromptBuilder`/`ReviewPromptBuilder` caps are sufficient; extra summarization calls cost tokens and add complexity. | Long runs or `fg-40` handoffs frequently hit truncation. Keep bounded, use a cheap/configured model, preserve `FR*`/`NFR*` IDs and untrusted delimiters. |
| OH-2 | Persistent project memory (agent-maintained `MEMORY.md` files/notes across runs) | Adds prompt tokens and a prompt-injection/secret-retention surface; per-ticket planning docs cover current needs. | Recurring project conventions/setup knowledge creates real onboarding cost. Always inject as untrusted, size-capped, human-reviewable content; never secrets. |
| OH-3 | Path-triggered repo rules / scoped skills | Extra prompt tokens and authoring/UI overhead; `AGENTS.md`/repo docs are enough today. | Monorepos or projects with divergent conventions need path-specific rules. Inject deterministically as untrusted content with budgets. |
| OH-4 | Lifecycle hooks (pre/post tool, stop, prompt-submit; command/prompt/agent modes) | `HARNESS_VERIFY_COMMANDS`, sandbox policy and publish guards already enforce the critical boundaries. | Projects need custom stop/pre-tool checks. Start with deterministic sandbox command hooks only; no host execution; audit/log. |
| OH-5 | Risk-annotated tool actions + confirmation policy (`LOW/MEDIUM/HIGH/UNKNOWN`) | Static sandbox/allowlist policy plus the question loop is safer for unattended runs; inline risk tags can be inconsistent. | Interactive/high-touch approval workflows need dynamic risk escalation. Inline annotation adds no extra model call; keep fail-closed. |
| OH-6 | General automations (schedules/webhooks → prompt or script, templates, Git-synced definitions) | Ticket-driven workflow, CI and existing background jobs cover current operations; arbitrary scripts/event sources are a large surface. | Recurring QA/dependency/issue-triage work becomes a product requirement. Start with narrow fixed templates, not arbitrary scripts. |
| OH-7 | Plugin/skill marketplace, presets, bundles and catalogs | Supply-chain/security burden and no current demand for shared component distribution. | Organizations need curated reusable policy packs. Prefer private/allowlisted catalogs only; never auto-trust community code. |
| OH-8 | Browser/desktop/VNC/VS Code/interactive terminal tools inside the worker sandbox | Large attack surface for unattended untrusted repos; current guarded tools are deliberate. | A dedicated disposable sandbox/image and explicit per-project opt-in exist. Keep egress/confirmation controls. |
| OH-9 | ACP delegation to external agent CLIs (Claude Code/Codex/Gemini/etc.) | OpenCode harness + provider registry already provides model flexibility while keeping supervisor/publish/security boundaries. | Bring-your-own-agent demand appears with sandbox/credential isolation understood. |
| OH-10 | OpenAI-compatible gateway / standalone agent-server protocol | Not our product job-to-be-done; current backend/API and harness own execution. | Exposing the runtime as a reusable API becomes an explicit product goal. |
| OH-11 | MCP tool integrations | Not needed yet; external tools expand network/secret/tool-permission surface. | A concrete integration need appears. Require per-project allowlist, tool/network policy and secret scoping. |
| OH-12 | Warm-pool deferred init / pre-warmed workers | Already tracked by `fg-155` D1 (opt-in warm cache/pool reuse); not duplicated here. | Promote through `fg-155` D1 after isolation proof. |
| OH-13 | Public-key signed short-lived capability tokens for agent-server/sandbox calls | Current runtime/enrollment tokens + backend scoping are adequate; public-key infrastructure is extra operational work. | Tokens cross a shared/multi-tenant sandbox or agent-server trust boundary. Would harden `fg-34`/`fg-148` paths. |
| OH-14 | Hosted critic-style success scoring / issue-category labels | The bounded goal judge is `fg-161`; hosted scoring/vendor dependency and calibration are not needed now. | Track through `fg-161` D1/D2 and `fg-37` D2; resume with a local/owned model, not a hosted dependency. |

## 3. Unselected spec-kit ideas — documented, not building

| Ref | Idea | Why parked | Resume when / constraints |
|---|---|---|---|
| SK-1 | Standalone cross-artifact analyzer and requirements-quality checklist commands | `fg-158` convergence covers ticket-level semantic gap checks; readiness/template checks cover structure. | Already tracked as `fg-158` D3 if a standalone planning-time analyzer is needed. |
| SK-2 | Append-only convergence task artifact (write new tasks to a task file) | The lightweight reviewer convergence output feeds the existing fix loop; a separate task-artifact convention waits for `fg-40`. | Already tracked as `fg-158` D1. |
| SK-3 | Extension/preset/workflow/bundle/catalog packaging model | Heavy process-customization surface and supply-chain concerns; static planning templates + suite configs suffice. | Customer-specific workflow requirements appear; start with private overrides, not a marketplace. |
| SK-4 | Version-stamped generated skills / artifact inventory | We do not generate agent skills from a managed pipeline yet. | Multi-agent/plugin/skill distribution becomes real; then stamp versions and expose provenance/inventory. |
| SK-5 | Structured bug-fix and idea-assessment extensions (`assess → fix → test` / `intake → research → shape → decide`) | Existing bug-fix protocol, regression-test rule, FUTURE_IDEAS triage and planning suites already cover this at lower ceremony. | Higher-assurance intake or post-incident workflow needs explicit verdict artifacts. Keep lightweight; do not replace current intake files wholesale. |
| SK-6 | Spec-of-specs / automatic decomposition into sub-specs | Overlaps `fg-40` task decomposition and `fg-154`/`fg-153` roadmap work. | Already owned by `fg-40`/`fg-154`; do not add a parallel decomposition system. |

## Promotion rule

To resume any parked item:

1. Confirm the resume trigger and that the item is still unpaid (some older
   `FUTURE_IDEAS.txt` notes may already be delivered by later tickets).
2. Promote it into a planning suite (or link it to an existing suite's deferred
   register) with explicit user approval.
3. Remove the parked row/state or mark it superseded in the same change, so one
   item never lives in two active places.
