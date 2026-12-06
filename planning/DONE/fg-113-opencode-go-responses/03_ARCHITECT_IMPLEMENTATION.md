# 03 — Implementation (fg-113)

## Plan

1. Map `opencode-go`/`opencode` to `@ai-sdk/openai` (Responses) with the
   provider's default base URL, preserving an explicit base URL.
2. Keep `vibecode` on `@ai-sdk/openai-compatible` and the key as a file ref.
3. Cover npm, default/custom base URLs and the key reference in the config test.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `agent/src/main/java/com/vibecode/agent/harness/OpenCodeConfigWriter.java` | MODIFY | Responses package and default base URLs for opencode-go/opencode. |
| `agent/src/test/java/com/vibecode/agent/harness/OpenCodeConfigWriterTest.java` | MODIFY | FR1/NFR1 config assertions. |
| `planning/fg-113-opencode-go-responses/*` | CREATE | This suite. |

Lane size: **2 code files / small**; planning docs are exempt.

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Agent unit | `OpenCodeConfigWriterTest` | npm + both default base URLs + custom base + key ref | `cd agent && mvn -Dtest=OpenCodeConfigWriterTest test` |
| FR2 | Live harness | local bare repo `demo.git` | worker completes, verifies, commits and pushes | see Results |
| NFR1 | Agent unit | all config tests | no key in config; vibecode package unchanged | same |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | author | None; self-check of the provider mapping, the custom base URL, the key reference and the live tool loop. | — | — |
| 1 | independent reviewer | None; the mapping, key reference and live tool loop verified; mutations fail without the fix. | — | passed |

Only blocking findings gate; non-blocking items go to `00` → Deferred register.

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-06 | `16eb3c0f` | Agent config 13/13; full agent 1322 tests (0 failures); live local-repo E2E run `9797420e` succeeded | OpenCode Go now posts `/responses`; the free route (`subq-savant-1.4-free`) added `hello.txt` + `test/hello.test.js`, `npm test` passed, and commit `33bc8a0` was pushed to `vibecode/ticket-1-add-hello-txt-and-its-node-test`; the ticket moved to `review`. |
| 2026-12-06 | `be0d4030` | Merged master agent 1343; config 13/13; live E2E `9797420e` | Merged as #448. The OpenCode Go Responses mapping is live; the V2 migration merged as #452. |
