# 03 — Implementation (fg-112)

## Plan

1. Add the `HARNESS_OPENCODE_API` mode and V2 paths/payloads to the client.
2. Normalize V2 events for the existing runner.
3. Port the guarded tools to V2 plugins and keep the built-in denials.
4. Bump the agent image to OpenCode 2.4.5 and set V2.
5. Cover the V2 client/transcript/plugin contract and run the live V2 E2E.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `agent/src/main/java/com/vibecode/agent/harness/OpenCodeClient.java` | MODIFY | V2 mode, paths/payloads, terminal wait, event normalization, plugin install. |
| `agent/src/main/java/com/vibecode/agent/harness/OpenCodeUsage.java` | MODIFY | V2 usage/tool extraction. |
| `agent/src/main/java/com/vibecode/agent/harness/HarnessEvent.java` | MODIFY | V2 permission message text. |
| `agent/src/main/resources/harness/v2-harness-tools.ts` | CREATE | V2 plugin registering the guarded tools. |
| `agent/src/test/java/com/vibecode/agent/harness/FakeOpenCodeServer.java` | MODIFY | V2 paths, events, diff. |
| `agent/src/test/java/com/vibecode/agent/harness/OpenCodeClientTest.java` | MODIFY | V2 paths, plugin wiring, usage/tool, delete/diff/permission/error. |
| `agent/Dockerfile` | MODIFY | 2.4.5 pin, V2 env, version assertion. |
| `planning/fg-112-opencode-v2/*` | CREATE | This suite. |

Lane size: **7 code files** + this suite; planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Agent unit | `OpenCodeClientTest` (V2) | create/prompt/delete/diff paths and payloads; terminal wait | `cd agent && mvn -Dtest=OpenCodeClientTest test` |
| FR2 | Agent unit | `OpenCodeClientTest` + `OpenCodeUsageTest` | text/idle/error/tool/permission and V2 usage/tool normalization | same |
| FR3 | Agent + live | `OpenCodeClientTest` (start wiring) + V2 E2E | plugin written/registered; built-in denials | `mvn -Dtest=OpenCodeClientTest test` + live run |
| FR4 | Image contract | Dockerfile assertion | pin 2.4.5 + V2 env; legacy default | grep/unit |
| NFR1 | All | existing suite | secrets, legacy behavior, no route/DB diff | `mvn test` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the V2 paths, event normalization, plugin registration, legacy default and the live V2 run. | — | — |
| 1 | independent reviewer | B1: V2 `/prompt` only queues, so the harness closed before the model finished. B2: V2 usage/tool events were invisible to the budget and doom-loop. B3: the claimed V2 E2E was the still-running legacy worker. B4: tests did not guard the V2 prompt path, start/plugin wiring, delete/diff/permission or error. | Wait for idle/error in `sendPrompt`; normalize V2 tool/usage events; ran a V2-only worker (`v2.4.5`, `HARNESS_OPENCODE_API=v2`) on ticket 3; added path/start/delete/diff/permission/error/usage tests and fixed the diff/session/question/ordinal/test-seam/Docker-version items | passed |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-06 | `64605ed3` + `de887d2b` | V2 client 28/28; focused 46/46; full agent 1343 (0 failures); real V2 run `d28f91f6` | V2-only worker (2.4.5, `HARNESS_OPENCODE_API=v2`) completed ticket 3: the prompt waited for `session.execution.succeeded`, the plugin registered the guarded tools, usage/tool events were recorded (5291/753 tokens, 7 tool calls), `hello.txt` + `test/hello.test.js` were pushed and `npm test` passed; ticket 3 → `review`, head `5cf0d2d`. The earlier `10c23f58` run was the legacy worker and is superseded. |
| 2026-12-06 | `8284c30f` | Merged master agent 1343; V2 client 28; real V2 run `d28f91f6` | Merged as #452; final head `462d11ab`. The V2 client/plugin and usage/tool normalization are live; open follow-ups D1-D6. |
