# 03 — Implementation (fg-180)

> **Owns:** work order, per-file changes, verification matrix, review record,
> results. Requirements live in `01`; design in `02`; status in `00`.

## Plan

1. Extend `StorageUsage` with bounded `df` parsing, free byte/inode counters and
   unavailable degradation — verify `StorageUsageTest`.
2. Add `StorageCounters`/`StorageEventPayload` enrichment/redaction and wire
   supervisor/processor counters and host fields — verify counter/redaction
   tests.
3. Add `DockerStorageInventory` and `host-storage.sh --inventory` bounded
   read-only inventory; emit `storage.inventory` — verify Java + shell tests.
4. Register backend storage event types and redaction schema tests; update
   docs/env/compose; run planning/matrix/full verification.

## Per-file changes

| File | Action | Change |
|---|---|---|
| `agent/src/main/java/com/vibecode/agent/supervisor/StorageUsage.java` | MODIFY | Free bytes/inodes, availability/warning, bounded/timeout `df`, graceful degradation, legacy constructor |
| `agent/src/main/java/com/vibecode/agent/supervisor/StorageCounters.java` | CREATE | Thread-safe cumulative storage counters and snapshot |
| `agent/src/main/java/com/vibecode/agent/supervisor/StorageEventPayload.java` | CREATE | Event enrichment, redaction and string/size bounds |
| `agent/src/main/java/com/vibecode/agent/supervisor/DockerStorageInventory.java` | CREATE | Bounded read-only Docker image/container/log inventory |
| `agent/src/main/java/com/vibecode/agent/supervisor/Supervisor.java` | MODIFY | Host fields/fail-closed sample, counters, `storage.sample_failed`, inventory event/default/env |
| `agent/src/main/java/com/vibecode/agent/harness/HarnessTicketProcessor.java` | MODIFY | Cleanup/failure counters on all storage events |
| `backend/src/services/HarnessEventService.js` | MODIFY | Register all `storage.*` known event types |
| `agent/scripts/host-storage.sh` | MODIFY | `--inventory`/`--json` bounded read-only inventory, accurate host free fields |
| `agent/src/test/java/.../StorageUsageTest.java` | CREATE | Parsing, free values, unavailable/timeout/invalid/interrupt, legacy ctor |
| `agent/src/test/java/.../StorageEventPayloadTest.java` | CREATE | Counters, enrichment, redaction/bounds |
| `agent/src/test/java/.../DockerStorageInventoryTest.java` | CREATE | Read-only inventory, sizes/logs, log-file-only entry cap, truncation, unavailable/timeout, bounds |
| `agent/src/test/java/.../SupervisorStorageTest.java` | MODIFY | Watermark host fields, cumulative counters, failed sample, inventory events/default |
| `agent/src/test/java/.../HarnessEventStorageTest.java` | MODIFY | New event types, inventory schema/redaction |
| `agent/src/test/java/.../HarnessTicketProcessorStorageTest.java` | MODIFY | Cleanup/failure counters and redaction |
| `backend/src/__tests__/harnessEventService.test.js` | MODIFY | FR5 known storage types |
| `backend/src/__tests__/harnessRedaction.test.js` | MODIFY | FR5 inventory schema/redaction |
| `agent/scripts/host-storage.test.sh` | VERIFY | Existing recovery/prune regression suite stays green |
| `scripts/agent-storage-observability.test.sh` | CREATE | Shell inventory bounds/no-prune/timeout/docs wiring tests |
| `agent/README.md`, `agent/.env.example`, `agent/docker-compose.yml`, `agent/docker-compose.remote.yml.example` | MODIFY | Events/fields/env/inventory docs and forwarding |
| `planning/DONE/fg-44-agent-storage-lifecycle/00_ARCHITECT_CHECKLIST.md`, `planning/DONE/fg-59-storage-hardening/00_ARCHITECT_CHECKLIST.md` | MODIFY | Link D12/D1 to fg-180 |
| `PENDING.txt`, `planning/HARNESS_ROADMAP.md` | MODIFY | Index fg-180 status |

## Verification matrix (canonical)

| Req | Layer | Test file | Test case | Command |
|---|---|---|---|---|
| FR1 | Agent | `agent/src/test/java/com/vibecode/agent/supervisor/StorageUsageTest.java`, `agent/src/test/java/com/vibecode/agent/supervisor/StorageEventPayloadTest.java`, `agent/src/test/java/com/vibecode/agent/supervisor/SupervisorStorageTest.java` | `parsesAccurateFreeBytesAndFreeInodes`, `enrichesWithCountersAndHostFreeValues`, `watermarkEventsIncludeHostFreeBytesInodesAndCounters` | `cd agent && mvn -B -ntp test` |
| FR2 | Agent | `agent/src/test/java/com/vibecode/agent/supervisor/StorageEventPayloadTest.java`, `agent/src/test/java/com/vibecode/agent/supervisor/SupervisorStorageTest.java`, `agent/src/test/java/com/vibecode/agent/harness/HarnessTicketProcessorStorageTest.java` | `countersAreCumulativeStableAndNonNegative`, `storageEventsAccumulateOrphanAndRefreshCounters`, `cleanupEventsCarryCumulativeCounters` | `cd agent && mvn -B -ntp test` |
| FR3 | Agent | `agent/src/test/java/com/vibecode/agent/supervisor/StorageUsageTest.java`, `agent/src/test/java/com/vibecode/agent/supervisor/StorageEventPayloadTest.java`, `agent/src/test/java/com/vibecode/agent/supervisor/SupervisorStorageTest.java`, `agent/src/test/java/com/vibecode/agent/harness/HarnessEventStorageTest.java` | `degradesWhenDfIsUnavailableWithoutThrowing`, `redactsSecretsAndBoundsWarnings`, `unavailableHostMetricsDegradeGracefullyAndKeepPressure`, `storageEventRedactionRemovesTokensAndBoundsStrings` | `cd agent && mvn -B -ntp test` |
| FR4 | Agent + Shell | `agent/src/test/java/com/vibecode/agent/supervisor/DockerStorageInventoryTest.java`, `agent/src/test/java/com/vibecode/agent/supervisor/SupervisorStorageTest.java`, `scripts/agent-storage-observability.test.sh` | `collectsImagesContainersAndContainerLogsReadOnly`, `boundsEntriesAndFlagsTruncation`, `degradesWhenDockerIsUnavailableOrTimesOut`, `dockerInventoryEmitsRedactedEventWithHostFields`, bounded `--inventory` JSON/no-prune/timeout cases | `bash scripts/agent-storage-observability.test.sh` |
| FR5 | Backend unit | `backend/src/__tests__/harnessEventService.test.js`, `backend/src/__tests__/harnessRedaction.test.js` | `registers fg-180 storage event types including inventory and sample failures`, `preserves storage inventory counters/bytes while redacting warnings` | `cd backend && npm test -- --runInBand src/__tests__/harnessEventService.test.js src/__tests__/harnessRedaction.test.js` |
| NFR1 | Agent + Shell | `agent/src/test/java/com/vibecode/agent/supervisor/StorageUsageTest.java`, `agent/src/test/java/com/vibecode/agent/supervisor/DockerStorageInventoryTest.java`, `agent/src/test/java/com/vibecode/agent/supervisor/SupervisorStorageTest.java`, `scripts/agent-storage-observability.test.sh` | `keepsTheTwoArgumentBackwardCompatibleConstructor`, `availabilitySnapshotPayloadHasStableSchema`, existing storage tests and shell recovery/regression checks | `bash scripts/agent-storage-observability.test.sh` |
| NFR2 | Docs/config + Shell | `scripts/agent-storage-observability.test.sh` | README/.env.example/Compose wiring assertions plus planning/matrix checks recorded in Results | `bash scripts/agent-storage-observability.test.sh` |

## Review record

| Round | Reviewer | Blocking findings | Resolution | Re-review |
|---|---|---|---|---|
| 1 | Independent review (PR #670) | `agent/scripts/host-storage.sh:256-277` `--inventory` only checked `docker info`; `images`/`ps` pipelines ended in `head ... || true`, discarding failures/timeouts and reporting `dockerAvailable:true` with zero counts and no warning. Nonblocking: `AGENT_STORAGE_CHECK_SECONDS=0` could permanently block spawn because `storageMetricsKnown` is set only in `storageTick`; log inventory counted root/directories against `maxEntries`; `00` status/completion checkboxes were stale. | Captured and checked `docker info`/`images`/`ps` exit statuses (including timeout 124) via `run_docker_list` preserving `PIPESTATUS`; any images/ps failure or timeout sets `dockerAvailable:false`, emits a fixed `failed`/`timed out` warning and zeroes counts in JSON and human output (documented in `02`). Added shell regression tests for non-zero and timeout failures of both `images`/`ps` in JSON and human output. Disabled sampling now allows spawns (`setStorageCheckIntervalSeconds` seam + `disabledStorageSamplingDoesNotBlockSpawns`). Log scan now counts only matching `*-json.log` files against `AGENT_DOCKER_INVENTORY_MAX_ENTRIES` (+ `countsOnlyLogFilesAgainstEntryLimit`); README/`.env.example` document `0`; `00` checkboxes updated. | Fix commit `70edea6e` (rebased; docs head `2c7acded`); awaiting independent re-review |
| 2 | Independent review non-blocking follow-up (PR #670 at `2c7acded`) | Planning `00`/`03` cited pre-rebase commit `6c3ad2a7`; `DockerStorageInventory.scanLogs` walked non-matching entries without a total traversal cap. | Updated evidence to post-rebase code commit `18553863`; added bounded traversal limit (`10k–100k`, scaled from `maxEntries`), package-private test seam, and `boundsLogTraversalEvenWhenNoFilesMatch` regression; documented traversal cap in `02`. | `18553863`; full agent suite 1806 tests passed; non-blocking nit resolved |

## Results

| Date | Commit | Suites | Outcome |
|---|---|---|---|
| 2026-12-30 | `02151cdd` (branch `feat/fg-180-storage-observability`) | Agent `mvn -B test` 1803 tests (0 failures, 10 skipped Docker-gated); backend full `npm test` 293 suites / 3924 tests; targeted backend `harnessEventService.test.js` + `harnessRedaction.test.js` 29 tests; `bash agent/scripts/host-storage.test.sh` 25/25; `bash scripts/agent-storage-observability.test.sh` 48/48; `node planning/verify-matrix.js --suite fg-180 --timeout 900` 7/7; `bash scripts/verify-local.sh --quick` passed (backend 293 suites / 3924 tests, frontend 94 files / 908 tests, contract 45 tests, lint/typecheck/build/planning); base+sandbox `docker compose config -q` passed; planning/templates/claims and `git diff --check` clean | PR #670 in review; implementation verified |
| 2026-12-30 | PR #670 docs update | Status/evidence/index labels set to `in_review` / `In review (#670)`; no code/test changes after the verification row above | Awaiting human review; unmerged |
| 2026-12-30 | `70edea6e` (rebased; branch `feat/fg-180-storage-observability`) | Round 1 fix: `cd agent && mvn -B -ntp test` 1805 tests (0 failures, 10 skipped); targeted `mvn -B -ntp -Dtest=SupervisorStorageTest,DockerStorageInventoryTest test` 31 tests; backend targeted `npm test -- --runInBand src/__tests__/harnessEventService.test.js src/__tests__/harnessRedaction.test.js` 29 tests; `bash scripts/agent-storage-observability.test.sh` 74/74; `bash agent/scripts/host-storage.test.sh` 25/25; `node planning/check-planning.js`, `node planning/check-templates.js`, `node planning/check-claims.js` passed; `node planning/verify-matrix.js --suite fg-180 --timeout 900` 7/7; `git diff --check` clean | Blocking finding resolved; nonblocking items addressed |
| 2026-12-31 | `18553863` | `cd agent && mvn -B -q test` 1806 tests (0 failures, 10 skipped); targeted `DockerStorageInventoryTest` passed; planning/templates checks and `git diff --check` clean | PR #670 non-blocking nits resolved: bounded log-dir traversal + post-rebase evidence refs |
