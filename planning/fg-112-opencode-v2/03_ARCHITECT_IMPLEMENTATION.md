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
| `agent/src/main/java/com/vibecode/agent/harness/OpenCodeClient.java` | MODIFY | V2 mode, paths, payloads, event normalization, permission/form replies. |
| `agent/src/main/java/com/vibecode/agent/harness/OpenCodeClient.java` | MODIFY | V2 mode, paths/payloads, event normalization, plugin install. |
| `agent/src/main/resources/harness/v2-harness-tools.ts` | CREATE | V2 plugin registering the guarded tools. |
| `agent/src/test/java/com/vibecode/agent/harness/FakeOpenCodeServer.java` | MODIFY | V2 endpoints/events. |
| `agent/src/test/java/com/vibecode/agent/harness/OpenCodeClientTest.java` | MODIFY | FR1/FR2 V2 tests. |
| `agent/src/test/java/com/vibecode/agent/harness/OpenCodeConfigWriterTest.java` | MODIFY | FR3 plugin assertions. |
| `agent/Dockerfile` | MODIFY | `OPENCODE_VERSION=2.4.5`, `HARNESS_OPENCODE_API=v2`. |
| `planning/fg-112-opencode-v2/*` | CREATE | This suite. |

Lane size: **5 code files** + this suite; planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Agent unit | `OpenCodeClientTest` (V2) | create/prompt/delete/diff paths and payloads | `cd agent && mvn -Dtest=OpenCodeClientTest test` |
| FR2 | Agent unit | `OpenCodeClientTest` + prompt runner | text/idle/error/tool/permission normalization | same |
| FR3 | Agent + live | `OpenCodeClientTest` + V2 E2E | V2 plugin registers the guarded tools; built-in denials | `mvn -Dtest=OpenCodeClientTest test` + live run |
| FR4 | Image contract | Dockerfile assertion | pin 2.4.5 + V2 env; legacy default | grep/unit |
| NFR1 | All | existing suite | secrets, legacy behavior, no route/DB diff | `mvn test` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the V2 paths, event normalization, plugin registration, legacy default and the live V2 run. | — | — |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-06 | Pending | V2 client/plugin 24 tests; full agent 1325 (0 failures); live V2 run `10c23f58` | V2 client used `/api/session`, `/api/session/:id/prompt` and `/api/event`; the plugin registered `sandbox_write`/`sandbox_edit`, the free route added `hello.txt` + `test/hello.test.js`, `npm test` passed, and commit `993fc9a` was pushed to `vibecode/ticket-2-v2-add-hello-txt-and-its-node-test`; ticket 2 → `review`. |
