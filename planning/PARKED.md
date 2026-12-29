# Parked Ideas — Not Building

**Decision:** the unowned items in this file are **parked / not building** for
now. They are documented so they can be resumed later if a real need appears.

- Parked items have **no new planning suite** in `PENDING.txt` and are not part
  of the current delivery scope. Do not implement or promote them without
  explicit user approval.
- This file does **not** own or change items already tracked in an existing
  suite's `## Deferred register (canonical)`. Those keep their single owner and
  state in that suite's `00_ARCHITECT_CHECKLIST.md`; they are listed only as
  references below.
- **PROV-1** and the unowned **Pile 4** items (deferred-improvement sections of
  `FUTURE_IDEAS.txt`) are explicitly parked alongside the unselected
  OpenHands/spec-kit ideas below.

## 1. PROV-1 / Pile 4 — explicitly not building

| Ref | Item | Decision | Why parked | Resume trigger |
|---|---|---|---|---|
| PROV-1 | Provider types `azure`, `google`, `cohere` (real adapters or hiding the options) | **Not building** | Deployments are intentionally manual; current providers cover the workflow. | A real deployment/provider requirement appears. |
| Pile 4 (unowned) | Parked deferred-improvement items in `FUTURE_IDEAS.txt`: S3 planning files, CDN caching, log aggregation, distributed tracing, lockout email, expanded Cypress E2E, Pact-style contract testing, planning diff viewer/PDF/AI generation/template marketplace, env-var docs generator, env hot reload, cache analytics, request-timeout UI, milestone Gantt chart, agent-list redesign | **Not building** | Nice-to-have infrastructure/UX polish; current single-instance/manual setup covers near-term needs. | Real scale, deployment, customer or UX pressure; first verify the item is still unpaid work. `FUTURE_IDEAS.txt` owns item details; done entries are excluded here and marked done there. |

## 2. Unowned OpenHands ideas — documented, not building

Selected pieces are already planned (`fg-158` convergence/clarify, `fg-159`
behavioral QA, `fg-160` stuck patterns, `fg-161` completion judge). The
remaining unowned ideas are parked here:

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
| OH-12 | Public-key signed short-lived capability tokens for agent-server/sandbox calls | Current runtime/enrollment tokens + backend scoping are adequate; public-key infrastructure is extra operational work. | Tokens cross a shared/multi-tenant sandbox or agent-server trust boundary. Would harden `fg-34`/`fg-148` paths. |

## 3. Unowned spec-kit ideas — documented, not building

| Ref | Idea | Why parked | Resume when / constraints |
|---|---|---|---|
| SK-1 | Extension/preset/workflow/bundle/catalog packaging model | Heavy process-customization surface and supply-chain concerns; static planning templates + suite configs suffice. | Customer-specific workflow requirements appear; start with private overrides, not a marketplace. |
| SK-2 | Version-stamped generated skills / artifact inventory | We do not generate agent skills from a managed pipeline yet. | Multi-agent/plugin/skill distribution becomes real; then stamp versions and expose provenance/inventory. |
| SK-3 | Structured bug-fix and idea-assessment extensions (`assess → fix → test` / `intake → research → shape → decide`) | Existing bug-fix protocol, regression-test rule, FUTURE_IDEAS triage and planning suites already cover this at lower ceremony. | Higher-assurance intake or post-incident workflow needs explicit verdict artifacts. Keep lightweight; do not replace current intake files wholesale. |

## 4. Tracked elsewhere — do not duplicate here

These items are already owned by an existing suite deferred register; their
owner/state is authoritative there:

| Idea | Owner |
|---|---|
| Warm-pool / deferred-init pre-warmed workers | `fg-155` D1 |
| Hosted critic-style success scoring, calibration and dashboard follow-ups | `fg-161` D1/D2 and `fg-37` D2 |
| Standalone cross-artifact analyzer / requirements-quality checklist | `fg-158` D3 |
| Append-only convergence task artifact | `fg-158` D1 |
| Spec-of-specs / sub-spec decomposition | `fg-40` / `fg-154` |
| Project Agents Table Migration | `fg-53` D11 |

## Promotion rule

To resume any parked unowned item:

1. Confirm the resume trigger and that the item is still unpaid.
2. Promote it into a planning suite with explicit user approval and remove/mark
   the parked row superseded in the same change.
3. For **Tracked elsewhere** items, promote through the owning suite's deferred
   register instead; never create a second owner here.
