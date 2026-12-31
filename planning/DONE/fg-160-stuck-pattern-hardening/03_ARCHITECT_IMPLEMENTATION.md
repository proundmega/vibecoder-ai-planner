# 03 — Implementation (fg-160)

## Plan

1. Add bounded sliding-window stuck patterns to `DoomLoopDetector` (error
   repeats, alternating ping-pong, monologue, context-window repeats) while
   keeping existing signature/call-ID behavior — verify: detector unit tests.
2. Extend config with validated pattern knobs (defaults on, `0` disables) and
   route every pattern through the existing question/continue/abort escalation
   with redacted diagnostics — verify: config + processor tests.
3. Create the detector for every run independent of the question loop; disabled
   loop aborts immediately without a question or publish; keep `doom_loop`
   event/question compatibility with pattern metadata — verify: processor tests.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `agent/src/main/java/com/vibecode/agent/harness/DoomLoopDetector.java` | MODIFY | Windowed pattern detectors, unified decision/diagnostics, reset across all windows. |
| `agent/src/main/java/com/vibecode/agent/harness/HarnessConfig.java` | MODIFY | Validated env thresholds for new patterns with bounded defaults. |
| `agent/src/main/java/com/vibecode/agent/harness/HarnessTicketProcessor.java` | MODIFY | Instantiate detector regardless of question loop; no-bridge immediate abort; pass pattern reason/metadata through escalation/event with no raw args. |
| `agent/src/test/java/com/vibecode/agent/harness/DoomLoopDetectorTest.java` | MODIFY | FR1 pattern/boundary/duplicate/false-positive tests; FR2 reset/diagnostics tests. |
| `agent/src/test/java/com/vibecode/agent/harness/HarnessTicketProcessorTest.java` | MODIFY | FR2 enabled escalate/continue cap/abort and disabled clean fail/no-publish tests. |
| `agent/src/test/java/com/vibecode/agent/harness/HarnessConfigTest.java` | MODIFY | Env defaults/bounds/invalid-value tests. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Agent unit | `agent/src/test/java/com/vibecode/agent/harness/DoomLoopDetectorTest.java` | Each windowed pattern, boundaries, disabled thresholds, dedupe and false positives | `cd agent && mvn -q -Dtest=DoomLoopDetectorTest test` |
| FR2 | Agent unit | `agent/src/test/java/com/vibecode/agent/harness/HarnessTicketProcessorTest.java`, `HarnessConfigTest.java` | Detector created loop on/off; enabled escalation/continue cap/abort; disabled immediate abort/no question/no publish; reset; redaction; env bounds | `cd agent && mvn -q -Dtest=HarnessTicketProcessorTest,HarnessConfigTest test` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | primary | None | — | — |
| 1 | planning review (PR #637) | No blocking findings; notes: detector lifecycle when question loop is disabled, wording for generic stuck patterns | Detector now created for every run; disabled loop aborts immediately without a question; keep `doom_loop` compatibility with pattern metadata | Merged in PR #640 (`5cde5c16`) |
| 2 | implementation review (PR #640) | 2 blocking: ordinary text counted as context-window errors/missed provider phrases; continue-cap abort lost trigger metadata | Fixed in `fa825777` and nit follow-up `4907f8fd`: error-only classification + provider phrases + `message.updated` info.error, preserved abort diagnostics, non-tool diagnostics clear tool metadata, transient fallback guard test, README env rows and operator-abort tests | Fixed in `fa825777`/`4907f8fd`; merged in PR #640 (`5cde5c16`) |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-29 | `91a79352` | `bash scripts/verify-local.sh` passed (agent 1645 tests, 10 skipped; backend/frontend/lint/typecheck/build/planning); targeted `DoomLoopDetectorTest`, `HarnessConfigTest`, `HarnessTicketProcessorTest` passed | PR #640 in review; tests passed |
| 2026-12-29 | `fa825777` | Review fixes: `bash scripts/verify-local.sh` passed (agent 1651 tests, 10 skipped; backend/frontend/lint/typecheck/build/planning); targeted context/abort/fallback tests passed | PR #640 updated; re-review pending |
| 2026-12-29 | `4907f8fd` | Nit follow-up: `bash scripts/verify-local.sh` passed (agent 1653 tests, 10 skipped; backend/frontend/lint/typecheck/build/planning); targeted non-tool diagnostics/message.updated info.error/transient fallback tests passed | PR #640 updated; re-review pending |
| 2026-12-30 | `5cde5c16` | Merge evidence: PR #640 merged as `5cde5c16`; existing verification evidence above retained; no new test run recorded | Merged (PR #640); suite moved to `DONE/` and index labels reconciled |
