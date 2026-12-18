# 03 — Implementation (fg-142)

## Plan

1. Forward review mode env vars in agent Compose and document them — verify:
   Compose/config tests.
2. Guard reviewer construction for `opencode`/`opencode-go` and add focused
   agent tests — verify: `mvn -Dtest=... test`.
3. Update the fg-140 runbook note and verify a review attempt no longer emits
   legacy 400 spam — verify: agent tests + targeted live smoke.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `agent/docker-compose.yml` | MODIFY | Forward `REVIEW_HARNESS_MODE` and `REVIEW_LEGACY_SHADOW` to supervisor. |
| `agent/.env.example`, `.env.example` | MODIFY | Document review mode defaults and OpenCode guidance. |
| `agent/src/main/java/com/vibecode/agent/AgentApp.java` | MODIFY | Treat OpenCode providers as harness-only; bounded warning when legacy requested; no repeated ticket message path. |
| `agent/src/test/java/com/vibecode/agent/AgentAppReviewModeTest.java` (or existing review-mode test) | CREATE/MODIFY | FR1/FR2/FR3/NFR1/NFR2 selection, no-legacy-call, CI client wiring and redaction assertions. |
| `planning/DONE/fg-140-jenkins-ci-integration/05_RUNBOOK.md` | MODIFY | Document `REVIEW_HARNESS_MODE=opencode` for local OpenCode reviewers. |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Agent/config | `agent/src/test/java/com/vibecode/agent/AgentAppReviewModeTest.java`, compose config check | Compose forwards mode/shadow vars and docs list allowed values | `cd agent && mvn -q -Dtest=AgentAppReviewModeTest test` |
| FR2 | Agent | `agent/src/test/java/com/vibecode/agent/AgentAppReviewModeTest.java` | OpenCode provider legacy mode skips legacy reviewer and posts no repeated failures | `cd agent && mvn -q -Dtest=AgentAppReviewModeTest test` |
| FR3 | Agent | `agent/src/test/java/com/vibecode/agent/AgentAppReviewModeTest.java`, `CiClientTest.java` | OpenCode mode builds ReviewWorker with CI context and bounded logs | `cd agent && mvn -q -Dtest=AgentAppReviewModeTest,CiClientTest test` |
| NFR1 | Agent | `agent/src/test/java/com/vibecode/agent/AgentAppReviewModeTest.java` | Warning/config output contains no provider key/token | `cd agent && mvn -q -Dtest=AgentAppReviewModeTest test` |
| NFR2 | Agent | existing `ReviewProcessorTest`, `AgentAppReviewModeTest` | Non-OpenCode legacy behavior unchanged | `cd agent && mvn test` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 0 | pending | pending planning review | — | — |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| — | — | — | Planned; not run |
