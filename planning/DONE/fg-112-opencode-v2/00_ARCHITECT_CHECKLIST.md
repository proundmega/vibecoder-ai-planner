---
id: "fg-112"
title: "Migrate the Harness Client to OpenCode V2"
status: done
priority: "P2"
effort: "Medium"
scope: "Agent"
template: full
risk: "high"
created: "2026-12-06"
updated: "2026-12-06"
pr: 452
branch: "feat/fg-112-opencode-v2"
depends_on: ["fg-113"]
---

# 00 — Migrate the Harness Client to OpenCode V2 (fg-112)

> **Full suite.** Requirements in `01`, design in `02`, verification and results
> in `03`. The harness is pinned to OpenCode 1.19.5; V2 changed the API, the
> event model and the tool/plugin loading contract.

## Why this ticket exists

OpenCode 2.x is the current client. Its server moved the API under `/api`,
changed session/prompt payloads and replaced the `message.part.updated` event
model with named `session.*`/`permission.*`/`form.*` events. The agent image
still pins 1.19.5, so the latest client cannot be used. This ticket adds a
V2 mode, normalizes V2 events for the existing prompt runner, ports the guarded
tools to V2 plugins, and bumps the image pin.

## Readiness gate (before implementation)

- [x] `01` has numbered requirements with testable acceptance statements.
- [x] `01` has assumptions/change impact; `02` has the current-state audit,
      V2 contract, failure modes and security sections.
- [x] `03` maps every requirement to a test; tests carry the requirement ID.
- [x] Deferred register is complete; `fg-113` is linked.
- [x] Review policy is applied and status evidence matches the status.

Canonical gate and risk rules: `planning/ENGINEERING_STANDARDS.md#planning-gates`.

## Status evidence

| Claim | Evidence | Checked |
|---|---|---|
| Plan merged | #452 (plan and implementation together), merged `8284c30f` | ☑ |
| Implementation completed | `462d11ab` (final PR head incl. the master merge; feature `64605ed3`, review fixes `de887d2b`) | ☑ |
| Verification results | `03` → Results (V2 client 28/28; focused 46/46; full agent 1343; real V2 run `d28f91f6`, head `5cf0d2d`, usage 5291/753/7 tool calls) | ☑ |

## Deferred register (canonical)

| ID | Item | Source | Category | Follow-up | State |
|---|---|---|---|---|---|
| D1 | Map V2 `form.created`/`form.replied` to the fg-55 question loop | self | Agent | follow-up | open |
| D2 | Detect the client version automatically instead of `HARNESS_OPENCODE_API` | self | Agent | follow-up | open |
| D3 | Live Docker-mode V2 `sandbox_bash` run (the V2 E2E used host mode) | self | Agent | follow-up | open |
| D4 | Port the V1 `sandbox_bash` 502/503/504 retry and progress metadata to the V2 plugin | fg-112 review | Agent | follow-up | open |
| D5 | Pin or checksum the V2 installer archive instead of trusting the fetched install script | fg-112 review | Supply chain | follow-up | open |
| D6 | If V2 emits legacy `message.updated` token events alongside `session.usage.updated`, dedupe the token source keys | fg-112 review | Agent | follow-up | open |

## Decisions needed from the user

*None; V2 is opt-in through `HARNESS_OPENCODE_API=v2` and the image pin.*

## Completion gate

- [x] Every requirement is met.
- [x] `03` matrix is green and has a dated Results row.
- [x] No non-waived `missing`/`partial` requirement remains.
- [x] `status: done` only after the implementation PR merged, and `pr` is set.
- [x] `PENDING.txt` / `HARNESS_ROADMAP.md` labels match this file.
- [x] Review record shows all blocking findings resolved.

Canonical gate: `planning/ENGINEERING_STANDARDS.md#planning-gates`.
